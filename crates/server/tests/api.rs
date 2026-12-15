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
