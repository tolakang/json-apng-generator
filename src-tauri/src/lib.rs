//! Tauri 2 shell: start the embedded FrameCraft server on 127.0.0.1:<random port> in a background
//! runtime, then open a webview window pointed at it. No Tauri IPC commands are exposed; the UI talks
//! to the local HTTP API exactly like the web version.

use tauri::{WebviewUrl, WebviewWindowBuilder};

fn start_server() -> std::net::SocketAddr {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind 127.0.0.1:0");
    listener.set_nonblocking(true).expect("nonblocking");
    let addr = listener.local_addr().expect("local addr");
    let cfg = framecraft_server::Config {
        addr: addr.to_string(),
        max_jobs: std::thread::available_parallelism().map(|n| n.get().clamp(1, 4)).unwrap_or(2),
        max_upload_mb: 2048,
        ttl_min: 24 * 60,
        token: None,
        ..Default::default()
    };
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
        rt.block_on(async move {
            let listener = tokio::net::TcpListener::from_std(listener).expect("tokio listener");
            if let Err(e) = framecraft_server::serve(cfg, listener).await {
                eprintln!("framecraft server stopped: {e}");
            }
        });
    });
    addr
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let addr = start_server();
    eprintln!("FrameCraft desktop: local server on http://{addr}");
    tauri::Builder::default()
        .setup(move |app| {
            let url = format!("http://{addr}/").parse().expect("valid url");
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("FrameCraft")
                .inner_size(1280.0, 860.0)
                .min_inner_size(380.0, 600.0)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running FrameCraft");
}
