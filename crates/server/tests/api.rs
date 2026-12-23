use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use image::ImageEncoder;
use janimate_server::{router, Config};
use tower::ServiceExt;

fn png(i: u32) -> Vec<u8> {
    let img = image::RgbaImage::from_fn(32, 32, |x, _| {
        if x == i {
            image::Rgba([255, 0, 0, 255])
        } else {
            image::Rgba([0, 0, 0, 0])
        }
    });
    let mut v = Vec::new();
    image::codecs::png::PngEncoder::new(&mut v)
        .write_image(img.as_raw(), 32, 32, image::ExtendedColorType::Rgba8)
        .unwrap();
    v
}

fn multipart(settings: &str, frames: &[Vec<u8>]) -> (String, Vec<u8>) {
    let b = "XxjanimateBoundaryxX";
    let mut body = Vec::new();
    body.extend(format!("--{b}\r\nContent-Disposition: form-data; name=\"settings\"\r\n\r\n{settings}\r\n").as_bytes());
    for (i, f) in frames.iter().enumerate() {
        body.extend(format!("--{b}\r\nContent-Disposition: form-data; name=\"frames\"; filename=\"f{i}.png\"\r\nContent-Type: image/png\r\n\r\n").as_bytes());
        body.extend(f);
        body.extend(b"\r\n");
    }
    body.extend(format!("--{b}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={b}"), body)
}

async fn json(app: &axum::Router, req: Request<Body>) -> (StatusCode, serde_json::Value) {
    let res = app.clone().oneshot(req).await.unwrap();
    let st = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (st, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
}

#[tokio::test]
async fn full_job_flow_and_auth() {
    let app = router(Config { token: Some("s3cret".into()), ..Config::default() });
    let (st, info) = json(&app, Request::get("/api/info").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(info["auth_required"], true);

    let frames: Vec<Vec<u8>> = (0..5).map(png).collect();
    let (ct, body) =
        multipart(r#"{"name":"t","quality":100,"effort":1,"formats":["apng","webp","dotlottie","lottie"]}"#, &frames);
    let unauth = Request::post("/api/jobs").header("content-type", &ct).body(Body::from(body.clone())).unwrap();
    assert_eq!(app.clone().oneshot(unauth).await.unwrap().status(), StatusCode::UNAUTHORIZED);

    let req = Request::post("/api/jobs")
        .header("content-type", &ct)
        .header("authorization", "Bearer s3cret")
        .body(Body::from(body))
        .unwrap();
    let (st, created) = json(&app, req).await;
    assert_eq!(st, StatusCode::OK, "{created}");
    let id = created["id"].as_str().unwrap().to_string();

    let mut status = serde_json::Value::Null;
    for _ in 0..200 {
        let (_, s) =
            json(&app, Request::get(format!("/api/jobs/{id}?token=s3cret")).body(Body::empty()).unwrap()).await;
        if s["status"] == "done" || s["status"] == "error" {
            status = s;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(status["status"], "done", "{status}");
    let outputs = status["report"]["outputs"].as_array().unwrap();
    assert_eq!(outputs.len(), 4);
    let url = outputs[0]["url"].as_str().unwrap();
    let res =
        app.clone().oneshot(Request::get(format!("{url}?token=s3cret")).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert!(bytes.starts_with(b"\x89PNG"));

    for path in [format!("/api/jobs/{id}/zip?token=s3cret"), format!("/api/zip?ids={id},{id}&token=s3cret")] {
        let res = app.clone().oneshot(Request::get(path).body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        assert!(bytes.starts_with(b"PK"));
    }
    let del = Request::delete(format!("/api/jobs/{id}"))
        .header("authorization", "Bearer s3cret")
        .body(Body::empty())
        .unwrap();
    assert_eq!(app.clone().oneshot(del).await.unwrap().status(), StatusCode::NO_CONTENT);
    let (st, _) = json(&app, Request::get(format!("/api/jobs/{id}?token=s3cret")).body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn bad_input_reports_error_and_static_ui_served() {
    let app = router(Config::default());
    let (ct, body) = multipart("{}", &[b"garbage".to_vec()]);
    let (_, created) =
        json(&app, Request::post("/api/jobs").header("content-type", ct).body(Body::from(body)).unwrap()).await;
    let id = created["id"].as_str().unwrap().to_string();
    let mut last = serde_json::Value::Null;
    for _ in 0..100 {
        let (_, s) = json(&app, Request::get(format!("/api/jobs/{id}")).body(Body::empty()).unwrap()).await;
        last = s;
        if last["status"] == "error" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(last["status"], "error");
    let res = app.clone().oneshot(Request::get("/").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let res = app.clone().oneshot(Request::get("/healthz").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}

fn temp_dir() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("janimate-test-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Send a JSON request with an optional session cookie; return status, body and any Set-Cookie session value.
async fn call(
    app: &axum::Router,
    method: &str,
    uri: &str,
    cookie: Option<&str>,
    body: Option<serde_json::Value>,
) -> (StatusCode, serde_json::Value, Option<String>) {
    let mut b = Request::builder().method(method).uri(uri);
    if let Some(c) = cookie {
        b = b.header("cookie", format!("fc_session={c}"));
    }
    let req = match body {
        Some(v) => b.header("content-type", "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let res = app.clone().oneshot(req).await.unwrap();
    let st = res.status();
    let set = res
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("fc_session="))
        .map(|v| v.split(';').next().unwrap_or("").to_string());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (st, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null), set)
}

#[tokio::test]
async fn accounts_sign_in_roles_and_job_privacy() {
    let dir = temp_dir();
    let cfg = Config {
        data_dir: Some(dir.clone()),
        admin: Some(("Boss".into(), "admin-pass-1".into())),
        ..Config::default()
    };
    let app = router(cfg);

    let (_, info, _) = call(&app, "GET", "/api/info", None, None).await;
    assert_eq!(info["accounts"], true);
    assert_eq!(info["auth_required"], true);
    let (_, me, _) = call(&app, "GET", "/api/me", None, None).await;
    assert!(me["user"].is_null());

    // Protected routes need a session; a wrong password is refused.
    let (st, _, _) = call(&app, "GET", "/api/users", None, None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"boss","password":"nope-nope"})))
            .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    let (st, body, admin) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"BOSS","password":"admin-pass-1"})))
            .await;
    assert_eq!(st, StatusCode::OK, "{body}");
    let admin = admin.expect("session cookie");
    assert_eq!(body["user"]["role"], "admin");
    let users_json = std::fs::read_to_string(dir.join("users.json")).unwrap();
    assert!(users_json.contains("$argon2id$") && !users_json.contains("admin-pass-1"), "only hashes on disk");

    // Admin adds a normal user.
    let (st, u, _) = call(
        &app,
        "POST",
        "/api/users",
        Some(&admin),
        Some(serde_json::json!({"username":"ana","password":"ana-pass-12"})),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{u}");
    let ana_id = u["id"].as_str().unwrap().to_string();
    let (st, _, _) = call(
        &app,
        "POST",
        "/api/users",
        Some(&admin),
        Some(serde_json::json!({"username":"ana","password":"another-pass"})),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT, "duplicate username");
    let (st, _, _) =
        call(&app, "POST", "/api/users", Some(&admin), Some(serde_json::json!({"username":"bo","password":"short"})))
            .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "short password");

    let (_, _, ana) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"ana","password":"ana-pass-12"})))
            .await;
    let ana = ana.unwrap();
    let (st, _, _) = call(&app, "GET", "/api/users", Some(&ana), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "normal users cannot manage users");

    // A job started by ana is hers: the admin can see it, another user cannot.
    let frames: Vec<Vec<u8>> = (0..3).map(png).collect();
    let (ct, body) = multipart(r#"{"name":"mine","effort":1,"formats":["apng"]}"#, &frames);
    let req = Request::post("/api/jobs")
        .header("content-type", &ct)
        .header("cookie", format!("fc_session={ana}"))
        .body(Body::from(body))
        .unwrap();
    let (st, created) = json(&app, req).await;
    assert_eq!(st, StatusCode::OK);
    let job = created["id"].as_str().unwrap().to_string();
    let (st, _, _) = call(&app, "GET", &format!("/api/jobs/{job}"), Some(&ana), None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = call(&app, "GET", &format!("/api/jobs/{job}"), Some(&admin), None).await;
    assert_eq!(st, StatusCode::OK);
    let (_, u2, _) = call(
        &app,
        "POST",
        "/api/users",
        Some(&admin),
        Some(serde_json::json!({"username":"cy","password":"cy-pass-123"})),
    )
    .await;
    let (_, _, cy) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"cy","password":"cy-pass-123"})))
            .await;
    let (st, _, _) = call(&app, "GET", &format!("/api/jobs/{job}"), cy.as_deref(), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "other people's jobs are invisible");

    // Dashboard numbers.
    let (_, list, _) = call(&app, "GET", "/api/users", Some(&admin), None).await;
    assert_eq!(list["stats"]["users"], 3);
    assert_eq!(list["stats"]["admins"], 1);
    let ana_row = list["users"].as_array().unwrap().iter().find(|u| u["username"] == "ana").unwrap().clone();
    assert_eq!(ana_row["jobs"], 1);

    // The last admin cannot lock themselves out.
    let admin_id = list["users"].as_array().unwrap().iter().find(|u| u["username"] == "boss").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (st, _, _) =
        call(&app, "PATCH", &format!("/api/users/{admin_id}"), Some(&admin), Some(serde_json::json!({"role":"user"})))
            .await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (st, _, _) = call(&app, "DELETE", &format!("/api/users/{admin_id}"), Some(&admin), None).await;
    assert_eq!(st, StatusCode::CONFLICT);

    // Disabling ana ends her session at once.
    let (st, _, _) =
        call(&app, "PATCH", &format!("/api/users/{ana_id}"), Some(&admin), Some(serde_json::json!({"disabled":true})))
            .await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = call(&app, "GET", &format!("/api/jobs/{job}"), Some(&ana), None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Change own password, then sign out.
    let cy = cy.unwrap();
    let (st, _, _) = call(
        &app,
        "POST",
        "/api/me/password",
        Some(&cy),
        Some(serde_json::json!({"current":"wrong-one","new":"cy-pass-456"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) = call(
        &app,
        "POST",
        "/api/me/password",
        Some(&cy),
        Some(serde_json::json!({"current":"cy-pass-123","new":"cy-pass-456"})),
    )
    .await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, _, cleared) = call(&app, "POST", "/api/logout", Some(&cy), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert_eq!(cleared.as_deref(), Some(""));
    let (_, me, _) = call(&app, "GET", "/api/me", Some(&cy), None).await;
    assert!(me["user"].is_null(), "signed out");

    // Deleting a user removes them.
    let cy_id = u2["id"].as_str().unwrap();
    let (st, _, _) = call(&app, "DELETE", &format!("/api/users/{cy_id}"), Some(&admin), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // Five wrong passwords lock the name for a while.
    for _ in 0..5 {
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"boss","password":"bad-bad-bad"})))
            .await;
    }
    let (st, _, _) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"boss","password":"admin-pass-1"})))
            .await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn projects_are_private_and_safe() {
    let dir = temp_dir();
    let cfg = Config {
        data_dir: Some(dir.clone()),
        admin: Some(("boss".into(), "admin-pass-1".into())),
        project_quota_mb: 1,
        ..Config::default()
    };
    let app = router(cfg);
    let (_, _, admin) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"boss","password":"admin-pass-1"})))
            .await;
    let admin = admin.unwrap();
    call(
        &app,
        "POST",
        "/api/users",
        Some(&admin),
        Some(serde_json::json!({"username":"ana","password":"ana-pass-12"})),
    )
    .await;
    let (_, _, ana) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"ana","password":"ana-pass-12"})))
            .await;
    let ana = ana.unwrap();

    // Save: the "project" part carries name + settings; frames keep their order.
    let frames: Vec<Vec<u8>> = (0..3).map(png).collect();
    // Same layout as `multipart`, but the JSON part is called "project".
    let (ct, raw) = multipart(r#"{"name":"walk cycle","settings":{"fps":12}}"#, &frames);
    let needle = b"name=\"settings\"";
    let at = raw.windows(needle.len()).position(|w| w == needle).unwrap();
    let mut body = raw[..at].to_vec();
    body.extend_from_slice(b"name=\"project\"");
    body.extend_from_slice(&raw[at + needle.len()..]);
    let save = |cookie: &str, uri: &str| {
        Request::post(uri)
            .header("content-type", &ct)
            .header("cookie", format!("fc_session={cookie}"))
            .body(Body::from(body.clone()))
            .unwrap()
    };
    let (st, p) = json(&app, save(&ana, "/api/projects")).await;
    assert_eq!(st, StatusCode::CREATED, "{p}");
    assert_eq!(p["name"], "walk cycle");
    assert_eq!(p["frames"].as_array().unwrap().len(), 3);
    assert_eq!(p["settings"]["fps"], 12);
    let id = p["id"].as_str().unwrap().to_string();

    let (_, list, _) = call(&app, "GET", "/api/projects", Some(&ana), None).await;
    assert_eq!(list["projects"].as_array().unwrap().len(), 1);
    let res = app
        .clone()
        .oneshot(
            Request::get(format!("/api/projects/{id}/frames/1"))
                .header("cookie", format!("fc_session={ana}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers()["content-security-policy"].to_str().unwrap().contains("sandbox"));
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(bytes.as_ref(), frames[1].as_slice(), "frames come back byte for byte");

    // Someone else (even an admin) cannot see or delete it; bad ids never reach the disk.
    let (st, _, _) = call(&app, "GET", &format!("/api/projects/{id}"), Some(&admin), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, _) = call(&app, "DELETE", &format!("/api/projects/{id}"), Some(&admin), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, _) = call(&app, "GET", "/api/projects/..%2F..%2Fusers.json", Some(&ana), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Overwrite keeps the id; the quota (1 MB here) is enforced.
    let (st, p2) = json(&app, save(&ana, &format!("/api/projects/{id}"))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(p2["id"], id.as_str());
    let big = vec![vec![7u8; 700 * 1024], vec![8u8; 700 * 1024]];
    let (ct2, body2) = multipart("", &big);
    let req = Request::post("/api/projects")
        .header("content-type", &ct2)
        .header("cookie", format!("fc_session={ana}"))
        .body(Body::from(body2))
        .unwrap();
    let (st, _) = json(&app, req).await;
    assert_eq!(st, StatusCode::INSUFFICIENT_STORAGE);

    // Cross-site POSTs are refused even with a valid cookie.
    let req = Request::post("/api/projects")
        .header("content-type", &ct)
        .header("origin", "https://evil.example")
        .header("host", "janimate.example")
        .header("cookie", format!("fc_session={ana}"))
        .body(Body::from(body.clone()))
        .unwrap();
    assert_eq!(app.clone().oneshot(req).await.unwrap().status(), StatusCode::FORBIDDEN);

    // Pages carry a CSP; deleting the project removes it; deleting the user removes their folder.
    let res = app.clone().oneshot(Request::get("/").body(Body::empty()).unwrap()).await.unwrap();
    assert!(res.headers()["content-security-policy"].to_str().unwrap().contains("default-src 'self'"));
    let (st, _, _) = call(&app, "DELETE", &format!("/api/projects/{id}"), Some(&ana), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    json(&app, save(&ana, "/api/projects")).await;
    let (_, users, _) = call(&app, "GET", "/api/users", Some(&admin), None).await;
    let ana_id = users["users"].as_array().unwrap().iter().find(|u| u["username"] == "ana").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(dir.join("projects").join(&ana_id).exists());
    call(&app, "DELETE", &format!("/api/users/{ana_id}"), Some(&admin), None).await;
    assert!(!dir.join("projects").join(&ana_id).exists(), "a deleted user's projects are removed");
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn finished_jobs_report_when_they_expire() {
    let app = router(Config::default());
    let frames: Vec<Vec<u8>> = (0..3).map(png).collect();
    let (ct, body) = multipart(r#"{"name":"t","effort":1,"formats":["apng"]}"#, &frames);
    let (_, created) =
        json(&app, Request::post("/api/jobs").header("content-type", &ct).body(Body::from(body)).unwrap()).await;
    let id = created["id"].as_str().unwrap().to_string();
    let mut status = serde_json::Value::Null;
    for _ in 0..200 {
        (_, status) = json(&app, Request::get(format!("/api/jobs/{id}")).body(Body::empty()).unwrap()).await;
        if status["status"] == "done" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(status["status"], "done");
    let left = status["expires_in"].as_u64().unwrap();
    assert!((3590..=3600).contains(&left), "deleted one hour after finishing, got {left}s");
    let res = app
        .clone()
        .oneshot(Request::get(format!("/api/jobs/{id}/files/t.png")).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.headers()["cache-control"], "private, no-store");
}

#[tokio::test]
async fn sign_up_waits_for_admin_approval() {
    let dir = temp_dir();
    let cfg = Config {
        data_dir: Some(dir.clone()),
        admin: Some(("boss".into(), "admin-pass-1".into())),
        ..Config::default()
    };
    let app = router(cfg);
    let (_, info, _) = call(&app, "GET", "/api/info", None, None).await;
    assert_eq!(info["signup"], true);

    let creds = serde_json::json!({"username":"Newbie","password":"newbie-pass-1"});
    let (st, body, cookie) = call(&app, "POST", "/api/register", None, Some(creds.clone())).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{body}");
    assert!(cookie.is_none(), "sign-up does not sign in");
    assert_eq!(body["username"], "newbie");
    // Same name again, bad name, short password.
    let (st, _, _) = call(&app, "POST", "/api/register", None, Some(creds.clone())).await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (st, _, _) = call(
        &app,
        "POST",
        "/api/register",
        None,
        Some(serde_json::json!({"username":"a b","password":"long-enough-1"})),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, _) =
        call(&app, "POST", "/api/register", None, Some(serde_json::json!({"username":"shorty","password":"short"})))
            .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Pending: the right password says "waiting", a wrong one says nothing more than usual.
    let (st, body, cookie) = call(&app, "POST", "/api/login", None, Some(creds.clone())).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert!(cookie.is_none());
    let _ = body; // plain-text message: "your account is waiting for an admin to approve it"
    let (st, _, _) = call(
        &app,
        "POST",
        "/api/login",
        None,
        Some(serde_json::json!({"username":"newbie","password":"wrong-pass-1"})),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    // Admin sees the request and approves it.
    let (_, _, admin) =
        call(&app, "POST", "/api/login", None, Some(serde_json::json!({"username":"boss","password":"admin-pass-1"})))
            .await;
    let admin = admin.unwrap();
    let (_, list, _) = call(&app, "GET", "/api/users", Some(&admin), None).await;
    assert_eq!(list["stats"]["pending"], 1);
    let id = list["users"].as_array().unwrap().iter().find(|u| u["username"] == "newbie").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (st, u, _) =
        call(&app, "PATCH", &format!("/api/users/{id}"), Some(&admin), Some(serde_json::json!({"pending":false})))
            .await;
    assert_eq!(st, StatusCode::OK, "{u}");
    assert_eq!(u["pending"], false);
    assert_eq!(u["role"], "user");
    let (st, _, _) =
        call(&app, "PATCH", &format!("/api/users/{id}"), Some(&admin), Some(serde_json::json!({"pending":true}))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _, cookie) = call(&app, "POST", "/api/login", None, Some(creds)).await;
    assert_eq!(st, StatusCode::OK);
    let member = cookie.unwrap();
    let (st, _, _) = call(&app, "GET", "/api/users", Some(&member), None).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "sign-ups are never admins");

    // Rejecting = deleting the request. And sign-up can be turned off.
    let (_, _, _) = call(
        &app,
        "POST",
        "/api/register",
        None,
        Some(serde_json::json!({"username":"spam","password":"spam-pass-1"})),
    )
    .await;
    let (_, list, _) = call(&app, "GET", "/api/users", Some(&admin), None).await;
    let spam = list["users"].as_array().unwrap().iter().find(|u| u["username"] == "spam").unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (st, _, _) = call(&app, "DELETE", &format!("/api/users/{spam}"), Some(&admin), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    let off = router(Config { data_dir: Some(dir), signup: false, ..Config::default() });
    let (_, info, _) = call(&off, "GET", "/api/info", None, None).await;
    assert_eq!(info["signup"], false);
    let (st, _, _) = call(
        &off,
        "POST",
        "/api/register",
        None,
        Some(serde_json::json!({"username":"late","password":"late-pass-1"})),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn deleting_a_job_stops_the_export() {
    let app = router(Config { max_jobs: 1, ..Config::default() });
    let noisy: Vec<Vec<u8>> = (0..12u32)
        .map(|i| {
            let img = image::RgbaImage::from_fn(700, 700, |x, y| {
                let v = (x * 7919 + y * 104_729 + i * 1_299_709).wrapping_mul(2_654_435_761);
                image::Rgba([v as u8, (v >> 8) as u8, (v >> 16) as u8, 255])
            });
            let mut out = Vec::new();
            image::codecs::png::PngEncoder::new(&mut out)
                .write_image(img.as_raw(), 700, 700, image::ExtendedColorType::Rgba8)
                .unwrap();
            out
        })
        .collect();
    let start = |settings: &str, frames: &[Vec<u8>]| {
        let (ct, body) = multipart(settings, frames);
        Request::post("/api/jobs").header("content-type", ct).body(Body::from(body)).unwrap()
    };
    let status = |id: String| Request::get(format!("/api/jobs/{id}")).body(Body::empty()).unwrap();

    let (_, slow) = json(&app, start(r#"{"quality":60,"effort":3,"formats":["webp"]}"#, &noisy)).await;
    let slow = slow["id"].as_str().unwrap().to_string();
    let (_, quick) = json(&app, start(r#"{"effort":1,"formats":["apng"]}"#, &[png(1), png(2)])).await;
    let quick = quick["id"].as_str().unwrap().to_string();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(json(&app, status(slow.clone())).await.1["status"], "running");
    assert_eq!(json(&app, status(quick.clone())).await.1["status"], "queued", "one job at a time");

    let del = Request::delete(format!("/api/jobs/{slow}")).body(Body::empty()).unwrap();
    assert_eq!(app.clone().oneshot(del).await.unwrap().status(), StatusCode::NO_CONTENT);
    let deleted = std::time::Instant::now();
    while json(&app, status(quick.clone())).await.1["status"] != "done" {
        assert!(deleted.elapsed().as_secs() < 60, "the deleted job still holds the only place");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    println!("the next job was done {:?} after the delete", deleted.elapsed());
}

#[tokio::test]
async fn tokens_with_special_characters_work_in_links() {
    let app = router(Config { token: Some("a+b/c=&d".into()), ..Config::default() });
    let status = |uri: &str| {
        let req = Request::get(uri).body(Body::empty()).unwrap();
        let app = app.clone();
        async move { app.oneshot(req).await.unwrap().status() }
    };
    assert_eq!(status("/api/jobs/x?token=a%2Bb%2Fc%3D%26d").await, StatusCode::NOT_FOUND);
    assert_eq!(status("/api/jobs/x?token=wrong").await, StatusCode::UNAUTHORIZED);
    assert_eq!(status("/api/jobs/x").await, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn page_files_are_checked_for_updates_every_time() {
    let app = router(Config::default());
    let get = |etag: Option<String>| {
        let mut req = Request::get("/app.js");
        if let Some(t) = etag {
            req = req.header("if-none-match", t);
        }
        app.clone().oneshot(req.body(Body::empty()).unwrap())
    };
    let first = get(None).await.unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    assert_eq!(first.headers()["cache-control"], "no-cache");
    let etag = first.headers()["etag"].to_str().unwrap().to_string();
    assert_eq!(get(Some(format!("W/{etag}"))).await.unwrap().status(), StatusCode::NOT_MODIFIED);
    assert_eq!(get(Some("\"old\"".into())).await.unwrap().status(), StatusCode::OK);
}
