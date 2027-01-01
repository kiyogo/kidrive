//! Everything not rewritten yet goes to the Go server.
//!
//! This is what lets the rewrite land a route at a time: both servers share one
//! database and one signing secret, so a person never notices which answered.

use std::{
    net::{Ipv4Addr, TcpListener},
    path::Path,
    time::Duration,
};

use axum::{
    body::Body,
    extract::Request,
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use http_body_util::BodyExt;
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioIo},
};
use serde_json::Value;
use tokio::process::{Child, Command};

use crate::error::envelope;

#[derive(Clone)]
pub struct Proxy {
    base: String,
    client: Client<HttpConnector, Body>,
}

/// Belong to one connection, so they must not be passed along.
const HOP: [&str; 7] = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding"];

impl Proxy {
    pub fn new(base: String) -> Self {
        Self { base, client: Client::builder(TokioExecutor::new()).build_http() }
    }

    pub async fn forward(&self, mut req: Request, ip: &str) -> Response {
        let path = req.uri().path_and_query().map_or("/", |p| p.as_str());
        let Ok(uri) = format!("{}{path}", self.base).parse::<Uri>() else {
            return envelope(StatusCode::BAD_REQUEST, "bad_request", "that address is not valid");
        };
        let upgrade = req.headers().get(header::UPGRADE).cloned();
        let ours = upgrade.is_some().then(|| hyper::upgrade::on(&mut req));

        *req.uri_mut() = uri;
        *req.version_mut() = axum::http::Version::HTTP_11;
        strip_hop(req.headers_mut());
        if !req.headers().contains_key("x-forwarded-for")
            && let Ok(v) = ip.parse()
        {
            req.headers_mut().insert("x-forwarded-for", v);
        }
        if let Some(u) = upgrade {
            req.headers_mut().insert(header::UPGRADE, u);
            req.headers_mut().insert(header::CONNECTION, "upgrade".parse().unwrap());
        }

        let mut res = match self.client.request(req).await {
            Ok(r) => r,
            Err(e) => {
                tracing::error!(error = %e, "the Go server did not answer");
                return envelope(
                    StatusCode::BAD_GATEWAY,
                    "legacy_unavailable",
                    "Máy chủ đang khởi động hoặc gặp sự cố, vui lòng thử lại sau",
                );
            }
        };
        if res.status() == StatusCode::SWITCHING_PROTOCOLS
            && let Some(ours) = ours
        {
            let theirs = hyper::upgrade::on(&mut res);
            tokio::spawn(async move {
                if let (Ok(a), Ok(b)) = (ours.await, theirs.await) {
                    let _ = tokio::io::copy_bidirectional(&mut TokioIo::new(a), &mut TokioIo::new(b)).await;
                }
            });
            return res.map(Body::new);
        }
        strip_hop(res.headers_mut());
        res.map(Body::new).into_response()
    }

    /// Asks the Go server for a document, as one of its own clients would.
    pub async fn get_json(&self, path: &str, token: Option<&str>) -> Option<Value> {
        let mut req = Request::get(format!("{}{path}", self.base));
        if let Some(t) = token {
            req = req.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        let res = tokio::time::timeout(Duration::from_secs(10), self.client.request(req.body(Body::empty()).ok()?)).await.ok()?.ok()?;
        if !res.status().is_success() {
            return None;
        }
        serde_json::from_slice(&res.into_body().collect().await.ok()?.to_bytes()).ok()
    }

    /// Waits until the Go server answers, which is also when its migrations
    /// have run.
    pub async fn ready(&self, limit: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        while tokio::time::Instant::now() < deadline {
            if self.get_json("/healthz", None).await.is_some() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    }
}

fn strip_hop(h: &mut HeaderMap) {
    for name in HOP {
        h.remove(name);
    }
    h.remove(header::UPGRADE);
}

/// Starts the Go binary on a loopback port nobody else can reach.
pub fn spawn(binary: &Path) -> Result<(Child, String), String> {
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).and_then(|l| l.local_addr()).map_err(|e| format!("no free port: {e}"))?.port();
    let addr = format!("127.0.0.1:{port}");
    let child = Command::new(binary)
        .arg("serve")
        // the same address twice is how the Go server is told not to open its
        // own web port, which is ours now
        .env("LISTEN_ADDR", &addr)
        .env("WEB_LISTEN_ADDR", &addr)
        .env_remove("LEGACY_BIN")
        .env_remove("LEGACY_URL")
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", binary.display()))?;
    Ok((child, format!("http://{addr}")))
}
