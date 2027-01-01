//! The server on its own, with no Go server behind it.

use std::{net::SocketAddr, path::Path, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::connect_info::MockConnectInfo,
    http::{Request, StatusCode},
    response::IntoResponse,
    routing::get,
};
use http_body_util::BodyExt;
use kidrive::{
    app::App,
    auth::{Scope, Tokens, User},
    config::{Config, Legacy},
    db::Db,
};
use serde_json::{Value, json};
use tower::ServiceExt;

struct Server {
    router: Router,
    dir: tempfile::TempDir,
    admin: String,
    member: String,
}

async fn server(source: &str) -> Server {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("web")).unwrap();
    std::fs::write(dir.path().join("web/index.html"), "the page").unwrap();
    let cfg = Config {
        listen: vec![],
        db_path: dir.path().join("db/x.sqlite"),
        jwt_secret: vec![7; 32],
        access_ttl: Duration::from_secs(60),
        refresh_ttl: Duration::from_secs(3600),
        public_base_url: String::new(),
        cors_origins: vec![],
        web_dir: Some(dir.path().join("web")),
        legacy: Legacy::None,
    };
    let db = Db::open(&cfg.db_path).unwrap();
    let users: Vec<User> = db.write(|tx| {
        for (id, role) in [("a", "admin"), ("m", "member")] {
            tx.execute("INSERT INTO users (id, username, password_hash, role, avatar_seed, created_at, updated_at) VALUES (?1, ?1, 'x', ?2, 's', 1, 1)", [id, role])?;
            tx.execute("INSERT INTO sessions (id, user_id, status, created_at, last_seen_at) VALUES (?1, ?1, 'active', 1, 1)", [id])?;
        }
        ["a", "m"].iter().map(|id| User::find(tx, id)).collect()
    }).await.unwrap();
    let tokens = Tokens::new(&cfg.jwt_secret, cfg.access_ttl);
    let token = |u: &User| tokens.issue(u, &u.id, Scope::Full).unwrap().0;
    let (admin, member) = (token(&users[0]), token(&users[1]));
    let router = App::new(&cfg, db, None, "test".into(), source).router().layer(MockConnectInfo(SocketAddr::from(([10, 0, 0, 1], 1))));
    Server { router, dir, admin, member }
}

impl Server {
    async fn raw(&self, method: &str, path: &str, token: &str) -> (StatusCode, Vec<u8>) {
        let req =
            Request::builder().method(method).uri(path).header("authorization", format!("Bearer {token}")).body(Body::empty()).unwrap();
        let res = self.router.clone().oneshot(req).await.unwrap();
        (res.status(), res.into_body().collect().await.unwrap().to_bytes().to_vec())
    }

    async fn json(&self, method: &str, path: &str, token: &str) -> (StatusCode, Value) {
        let (s, b) = self.raw(method, path, token).await;
        (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
}

#[tokio::test]
async fn ported_routes_answer_and_the_rest_say_they_are_missing() {
    let s = server("").await;
    for path in [
        "/status",
        "/users",
        "/sessions",
        "/devices/pending",
        "/activity",
        "/server/settings",
        "/photo-index",
        "/photo-state",
        "/photo-model",
        "/admin/invites",
        "/admin/devices/pending",
    ] {
        // settings are written by the Go server's first start, so without one
        // the row is absent and these two cannot be expected to work
        let want = if ["/status", "/server/settings"].contains(&path) { StatusCode::INTERNAL_SERVER_ERROR } else { StatusCode::OK };
        assert_eq!(s.raw("GET", &format!("/api/v1{path}"), &s.admin).await.0, want, "{path}");
    }
    for (method, path) in
        [("GET", "/api/v1/nodes"), ("PATCH", "/api/v1/server/settings"), ("GET", "/s/token"), ("POST", "/api/v1/auth/login")]
    {
        let (code, body) = s.json(method, path, &s.admin).await;
        assert_eq!((code, &body["error"]["code"]), (StatusCode::NOT_IMPLEMENTED, &json!("not_ported")), "{method} {path}");
    }
}

#[tokio::test]
async fn the_page_answers_its_own_routes_and_never_leaves_its_directory() {
    let s = server("").await;
    for path in ["/", "/files", "/settings/account"] {
        assert_eq!(s.raw("GET", path, "").await, (StatusCode::OK, b"the page".to_vec()), "{path}");
    }
    assert_eq!(s.raw("GET", "/missing.js", "").await.0, StatusCode::NOT_FOUND);
    std::fs::write(s.dir.path().join("secret.txt"), "no").unwrap();
    for path in ["/../secret.txt", "/..%2fsecret.txt", "//etc/passwd.txt", "/web/../../secret.txt"] {
        assert_eq!(s.raw("GET", path, "").await.0, StatusCode::NOT_FOUND, "{path}");
    }
}

#[tokio::test]
async fn a_flood_is_slowed_down_per_account() {
    let s = server("").await;
    let mut codes = Vec::new();
    for _ in 0..140 {
        codes.push(s.raw("GET", "/api/v1/photo-model", &s.member).await.0);
    }
    assert!(codes[..90].iter().all(|c| *c == StatusCode::OK));
    assert!(codes.contains(&StatusCode::TOO_MANY_REQUESTS));
    assert_eq!(s.raw("GET", "/api/v1/photo-model", &s.admin).await.0, StatusCode::OK, "one account slowed another");
}

/// Stands in for the model host: a redirect carrying the checksum, then bytes.
async fn host(body: &'static [u8], sum: String) -> String {
    let app = Router::new().route("/at/{name}", get(move || async move { body })).route(
        "/{name}",
        get(move |axum::extract::Path(n): axum::extract::Path<String>| async move {
            (StatusCode::FOUND, [("location", format!("/at/{n}")), ("x-linked-etag", format!("\"{sum}\""))]).into_response()
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await });
    url
}

async fn settle(s: &Server) -> Value {
    for _ in 0..200 {
        let st = s.json("GET", "/api/v1/photo-model", &s.admin).await.1;
        if st["downloading"] == false {
            return st;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the download never finished");
}

#[tokio::test]
async fn the_model_is_checked_before_it_is_used() {
    let good = server(&host(b"model", kidrive::db::hash_token("model")).await).await;
    assert_eq!(good.raw("POST", "/api/v1/photo-model", &good.member).await.0, StatusCode::FORBIDDEN);
    assert_eq!(good.raw("POST", "/api/v1/photo-model", &good.admin).await.0, StatusCode::ACCEPTED);
    let st = settle(&good).await;
    assert_eq!((&st["ready"], &st["failed"]), (&json!(true), &json!(false)));
    assert_eq!(good.raw("GET", "/api/v1/photo-model/clip-text.onnx", &good.member).await, (StatusCode::OK, b"model".to_vec()));

    let bad = server(&host(b"damaged", kidrive::db::hash_token("model")).await).await;
    bad.raw("POST", "/api/v1/photo-model", &bad.admin).await;
    let st = settle(&bad).await;
    assert_eq!((&st["ready"], &st["failed"]), (&json!(false), &json!(true)));
    assert!(empty(&bad.dir.path().join("db/models")), "a damaged file was left behind");
}

fn empty(dir: &Path) -> bool {
    std::fs::read_dir(dir).unwrap().next().is_none()
}
