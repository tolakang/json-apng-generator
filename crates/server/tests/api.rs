use axum::body::Body;
use axum::http::{Request, StatusCode};
use framecraft_server::{router, Config};
use http_body_util::BodyExt;
use image::ImageEncoder;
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
    let b = "XxFrameCraftBoundaryxX";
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
    let d = std::env::temp_dir().join(format!("framecraft-test-{}", uuid::Uuid::new_v4().simple()));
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
