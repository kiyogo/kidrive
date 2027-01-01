//! Routing, and the layers every request passes through.

use std::{
    collections::HashMap,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{ConnectInfo, FromRequest, FromRequestParts, Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use rusqlite::Connection;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json, value::RawValue};

use crate::{
    auth::{Auth, Claims, Pair, Scope, Standing, User},
    config::Config,
    db::Db,
    error::{Error, Result},
    legacy::Proxy,
    photos::{self, Entry, Photos},
    web,
};

const MAX_JSON: usize = 1 << 20;

#[derive(Clone)]
pub struct App(Arc<Inner>);

struct Inner {
    auth: Auth,
    photos: Photos,
    legacy: Option<Proxy>,
    /// What the Go server calls itself, so clients see one version number.
    version: String,
    public_base_url: String,
    cors: Vec<String>,
    web_dir: Option<PathBuf>,
    api_limit: Limiter,
    auth_limit: Limiter,
    started: Instant,
}

impl App {
    pub fn new(cfg: &Config, db: Db, legacy: Option<Proxy>, version: String, model_source: &str) -> Self {
        let models = cfg.db_path.parent().unwrap_or(std::path::Path::new(".")).join("models");
        Self(Arc::new(Inner {
            auth: Auth { db: db.clone(), tokens: crate::auth::Tokens::new(&cfg.jwt_secret, cfg.access_ttl), refresh_ttl: cfg.refresh_ttl },
            photos: Photos::new(db, models, model_source),
            legacy,
            version,
            public_base_url: cfg.public_base_url.clone(),
            cors: cfg.cors_origins.clone(),
            web_dir: cfg.web_dir.clone(),
            api_limit: Limiter::new(30.0, 90.0),
            auth_limit: Limiter::new(5.0, 30.0),
            started: Instant::now(),
        }))
    }

    pub fn router(self) -> Router {
        let api = Router::new()
            .route("/status", get(status))
            .route("/invites/{code}/check", get(check_invite))
            .route("/auth/refresh", post(refresh))
            .route("/auth/session/{id}/status", get(standing))
            .route("/auth/logout", post(logout))
            .route("/me/profile", axum::routing::patch(profile))
            .route("/auth/2fa/begin", post(totp_begin))
            .route("/auth/2fa/verify", post(totp_verify))
            .route("/auth/2fa/disable", post(totp_disable))
            .route("/users", get(directory))
            .route("/sessions", get(sessions))
            .route("/devices/pending", get(pending))
            .route("/admin/devices/pending", get(all_pending))
            .route("/activity", get(activity))
            .route("/server/settings", get(settings))
            .route("/admin/invites", get(invites).post(create_invite))
            .route("/admin/invites/{id}", delete(revoke_invite))
            .route("/photo-index", get(photo_list).put(photo_save))
            .route("/photo-index/faces", delete(photo_forget))
            .route("/photo-state", get(photo_state).put(photo_save_state))
            .route("/photo-model", get(photo_model).post(photo_download))
            .route("/photo-model/{name}", get(photo_file));
        Router::new()
            .route("/healthz", get(health))
            .nest("/api/v1", api)
            // both: a path nobody ported, and a method nobody ported on a path
            // somebody did
            .fallback(elsewhere)
            .method_not_allowed_fallback(elsewhere)
            .layer(from_fn_with_state(self.clone(), headers))
            .with_state(self)
    }
}

/// Whatever is left: the web interface, or a route still on the Go server.
async fn elsewhere(State(app): State<App>, Ip(ip): Ip, req: Request) -> Response {
    let path = req.uri().path();
    if path.starts_with("/api/") || path.starts_with("/s/") || path == "/ws" || path == "/metrics" || path == "/healthz" {
        return match &app.0.legacy {
            Some(go) => go.forward(req, &ip).await,
            None => Error::NotPorted.into_response(),
        };
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    web::serve(app.0.web_dir.as_ref(), path).await
}

/// Request id, CORS and the small set of security headers. `insert` rather than
/// `append`, so a response from the Go server does not carry each one twice.
async fn headers(State(app): State<App>, mut req: Request, next: Next) -> Response {
    let id = req
        .headers()
        .get("x-request-id")
        .filter(|v| !v.is_empty() && v.len() <= 64)
        .cloned()
        .unwrap_or_else(|| HeaderValue::from_str(&format!("req-{}", &crate::auth::new_id()[..18])).unwrap());
    req.headers_mut().insert("x-request-id", id.clone());
    let origin = req.headers().get(header::ORIGIN).cloned();
    let (method, path, began) = (req.method().clone(), req.uri().path().to_owned(), Instant::now());

    let mut res = if method == Method::OPTIONS { StatusCode::NO_CONTENT.into_response() } else { next.run(req).await };

    tracing::info!(%method, path, status = res.status().as_u16(), ms = began.elapsed().as_millis() as u64, "request");
    let h = res.headers_mut();
    h.insert("x-request-id", id);
    for (k, v) in [
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-resource-policy", "cross-origin"),
    ] {
        h.insert(k, HeaderValue::from_static(v));
    }
    if let Some(o) = origin
        && (app.0.cors.is_empty() || o.to_str().is_ok_and(|o| app.0.cors.iter().any(|c| c == o.trim_end_matches('/'))))
    {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o);
        for (k, v) in [
            (header::VARY, "Origin"),
            (header::ACCESS_CONTROL_ALLOW_CREDENTIALS, "true"),
            (header::ACCESS_CONTROL_MAX_AGE, "86400"),
            (header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS"),
            (
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                "Authorization, Content-Type, Idempotency-Key, X-Request-Id, Range, If-None-Match, If-Modified-Since, Tus-Resumable, Upload-Length, Upload-Offset, Upload-Metadata, Upload-Defer-Length, X-CSRF-Token",
            ),
            (
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                "Location, Upload-Offset, Upload-Length, Tus-Resumable, Tus-Version, Tus-Extension, Tus-Max-Size, Local-Drive-Node-Id, X-Request-Id, Content-Length, Content-Range, Accept-Ranges, Content-Disposition, ETag, Last-Modified",
            ),
        ] {
            h.insert(k, HeaderValue::from_static(v));
        }
    }
    res
}

/* ---- extractors ---- */

/// The caller's address. Forwarded headers are believed, as the Go server does,
/// because the usual setup is a proxy on the same machine.
struct Ip(String);

impl FromRequestParts<App> for Ip {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(p: &mut Parts, _: &App) -> std::result::Result<Self, Self::Rejection> {
        let from = |k: &str| {
            p.headers
                .get(k)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(',').next())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_owned)
        };
        Ok(Self(from("x-forwarded-for").or_else(|| from("x-real-ip")).unwrap_or_else(|| {
            p.extensions.get::<ConnectInfo<SocketAddr>>().map_or(String::new(), |c| c.0.ip().to_canonical().to_string())
        })))
    }
}

fn bearer(h: &HeaderMap) -> Option<&str> {
    let (scheme, token) = h.get(header::AUTHORIZATION)?.to_str().ok()?.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim()).filter(|t| !t.is_empty())
}

/// Somebody signed in, whatever state their account is in.
struct Caller {
    user: User,
    claims: Claims,
    ip: String,
}

impl Caller {
    async fn read(p: &mut Parts, app: &App, pending_ok: bool) -> Result<Self> {
        let claims = app.0.auth.tokens.parse(bearer(&p.headers).ok_or(Error::SignIn)?).ok_or(Error::SignInAgain)?;
        if claims.scope == Scope::Pending && !pending_ok {
            return Err(Error::DevicePending);
        }
        let user = app.0.auth.validate(&claims).await?;
        let Ok(Ip(ip)) = Ip::from_request_parts(p, app).await;
        if !pending_ok {
            app.0.api_limit.take(&format!("user:{}", user.id))?;
        }
        Ok(Self { user, claims, ip })
    }
}

impl FromRequestParts<App> for Caller {
    type Rejection = Error;
    async fn from_request_parts(p: &mut Parts, app: &App) -> Result<Self> {
        Self::read(p, app, false).await
    }
}

/// A caller whose own password is set, which everything but reading needs.
struct Settled(Caller);

impl FromRequestParts<App> for Settled {
    type Rejection = Error;
    async fn from_request_parts(p: &mut Parts, app: &App) -> Result<Self> {
        let c = Caller::read(p, app, false).await?;
        if c.user.must_change_password && !matches!(p.method, Method::GET | Method::HEAD) {
            return Err(Error::MustChangePassword);
        }
        Ok(Self(c))
    }
}

struct Admin(Caller);

impl FromRequestParts<App> for Admin {
    type Rejection = Error;
    async fn from_request_parts(p: &mut Parts, app: &App) -> Result<Self> {
        let Settled(c) = Settled::from_request_parts(p, app).await?;
        if c.user.admin { Ok(Self(c)) } else { Err(Error::AdminOnly) }
    }
}

/// A JSON body, answering with this API's own envelope when it is wrong.
struct Body_<T>(T);

impl<T: DeserializeOwned> FromRequest<App> for Body_<T> {
    type Rejection = Error;
    async fn from_request(req: Request, _: &App) -> Result<Self> {
        let bytes = to_bytes(req.into_body(), MAX_JSON).await.map_err(|_| Error::BadJson)?;
        serde_json::from_slice(&bytes).map(Self).map_err(|_| Error::BadJson)
    }
}

type Params = Query<HashMap<String, String>>;

fn text(q: &Params, key: &str) -> String {
    q.get(key).map_or(String::new(), |v| v.trim().to_owned())
}

fn number(q: &Params, key: &str, default: i64) -> i64 {
    text(q, key).parse().unwrap_or(default)
}

/* ---- rate limiting ---- */

/// A token bucket per key. Idle keys are dropped so the map cannot grow forever.
struct Limiter {
    rate: f64,
    burst: f64,
    buckets: Mutex<HashMap<String, (f64, Instant)>>,
}

impl Limiter {
    fn new(rate: f64, burst: f64) -> Self {
        Self { rate, burst, buckets: Mutex::default() }
    }

    fn take(&self, key: &str) -> Result<()> {
        let now = Instant::now();
        let mut map = self.buckets.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() > 10_000 {
            map.retain(|_, (_, seen)| now - *seen < Duration::from_secs(60));
        }
        let (left, seen) = map.entry(key.to_owned()).or_insert((self.burst, now));
        *left = (*left + (now - *seen).as_secs_f64() * self.rate).min(self.burst);
        *seen = now;
        if *left < 1.0 {
            return Err(Error::RateLimited);
        }
        *left -= 1.0;
        Ok(())
    }
}

/* ---- handlers: public ---- */

async fn health(State(app): State<App>) -> Json<Value> {
    Json(json!({ "status": "ok", "version": app.0.version, "uptime_sec": app.0.started.elapsed().as_secs() }))
}

async fn status(State(app): State<App>, Ip(ip): Ip) -> Result<Json<Value>> {
    app.0.api_limit.take(&format!("ip:{ip}"))?;
    let version = app.0.version.clone();
    app.0
        .auth
        .db
        .read(move |c| {
            let s = settings_row(c)?;
            let empty: bool = c.query_row("SELECT NOT EXISTS (SELECT 1 FROM users)", [], |r| r.get(0))?;
            let ready: bool = c.query_row("SELECT EXISTS (SELECT 1 FROM libraries WHERE status = 'online')", [], |r| r.get(0))?;
            Ok(Json(json!({
                "name": s["server_name"], "server_id": s["server_id"], "version": version, "setup_required": empty,
                "require_device_approval": false, "allow_self_registration": s["allow_self_registration"], "ready": ready,
            })))
        })
        .await
}

async fn check_invite(State(app): State<App>, Ip(ip): Ip, Path(code): Path<String>) -> Result<Json<Value>> {
    app.0.api_limit.take(&format!("ip:{ip}"))?;
    Ok(Json(app.0.auth.check_invite(&code).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RefreshBody {
    #[serde(default)]
    refresh_token: String,
}

async fn refresh(State(app): State<App>, Ip(ip): Ip, Body_(b): Body_<RefreshBody>) -> Result<Json<Value>> {
    app.0.auth_limit.take(&format!("ip:{ip}"))?;
    let pair = app.0.auth.refresh(&b.refresh_token).await?;
    Ok(Json(app.pair_body(pair, None).await))
}

impl App {
    /// The account part carries how much space is used, which depends on ZFS
    /// and is still worked out by the Go server.
    async fn pair_body(&self, p: Pair, status: Option<&str>) -> Value {
        let user = match &self.0.legacy {
            Some(go) => go.get_json("/api/v1/me", Some(&p.access)).await,
            None => None,
        }
        .unwrap_or_else(|| p.user.body());
        let mut b = json!({ "access_token": p.access, "refresh_token": p.refresh, "expires_at": p.expires_at, "session_id": p.session, "user": user });
        if let Some(s) = status {
            b["status"] = json!(s);
        }
        b
    }
}

/* ---- handlers: account ---- */

async fn standing(State(app): State<App>, Path(id): Path<String>, req: Request) -> Result<Json<Value>> {
    let c = Caller::read(&mut req.into_parts().0, &app, true).await?;
    Ok(Json(match app.0.auth.standing(&c.user.id, &id).await? {
        Standing::Waiting(s) => json!({ "status": s, "poll_after_ms": 4500 }),
        Standing::Active(p) => app.pair_body(*p, Some("active")).await,
    }))
}

async fn logout(State(app): State<App>, c: Caller) -> Result<StatusCode> {
    app.0.auth.logout(&c.user.id, &c.claims.sid, &c.ip).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProfileBody {
    #[serde(default)]
    display_name: String,
}

async fn profile(State(app): State<App>, Settled(c): Settled, Body_(b): Body_<ProfileBody>) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.rename(&c.user.id, &b.display_name).await?.body()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TotpBody {
    #[serde(default)]
    code: String,
    #[serde(default)]
    password: String,
}

async fn totp_begin(State(app): State<App>, Settled(c): Settled) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.begin_totp(&c.user.id).await?))
}

async fn totp_verify(State(app): State<App>, Settled(c): Settled, Body_(b): Body_<TotpBody>) -> Result<StatusCode> {
    app.0.auth.confirm_totp(&c.user.id, &b.code, &c.ip).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn totp_disable(State(app): State<App>, Settled(c): Settled, Body_(b): Body_<TotpBody>) -> Result<StatusCode> {
    app.0.auth.disable_totp(&c.user.id, b.password, &c.ip).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn directory(State(app): State<App>, _: Settled, q: Params) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.directory(&text(&q, "q")).await?))
}

async fn sessions(State(app): State<App>, Settled(c): Settled) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.sessions(&c.user.id, &c.claims.sid).await?))
}

async fn pending(State(app): State<App>, Settled(c): Settled) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.pending(Some(&c.user.id)).await?))
}

async fn all_pending(State(app): State<App>, _: Admin) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.pending(None).await?))
}

async fn activity(State(app): State<App>, Settled(c): Settled, q: Params) -> Result<Json<Value>> {
    Ok(Json(
        app.0.auth.activity(&c.user.id, text(&q, "node_id"), text(&q, "action"), number(&q, "limit", 50), number(&q, "before", 0)).await?,
    ))
}

fn settings_row(c: &Connection) -> Result<Value> {
    Ok(c.query_row("SELECT server_id, server_name, require_device_approval, enable_lan_discovery, allow_self_registration,
        trash_retention_days, version_retention_count, version_retention_days, COALESCE(setup_completed_at,0) FROM server_settings WHERE id = 1", [], |r| Ok(json!({
        "server_id": r.get::<_, String>(0)?, "server_name": r.get::<_, String>(1)?, "require_device_approval": r.get::<_, bool>(2)?,
        "enable_lan_discovery": r.get::<_, bool>(3)?, "allow_self_registration": r.get::<_, bool>(4)?, "trash_retention_days": r.get::<_, i64>(5)?,
        "version_retention_count": r.get::<_, i64>(6)?, "version_retention_days": r.get::<_, i64>(7)?, "setup_completed_at": r.get::<_, i64>(8)?,
    })))?)
}

async fn settings(State(app): State<App>, _: Settled) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.db.read(settings_row).await?))
}

/* ---- handlers: invites ---- */

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InviteBody {
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    expires_at: Option<i64>,
}

async fn create_invite(State(app): State<App>, Admin(c): Admin, Body_(b): Body_<InviteBody>) -> Result<Response> {
    let i = app
        .0
        .auth
        .create_invite(&c.user.id, &b.label.unwrap_or_default(), b.expires_at.unwrap_or_default(), &c.ip, &app.0.public_base_url)
        .await?;
    Ok((StatusCode::CREATED, Json(i)).into_response())
}

async fn invites(State(app): State<App>, _: Admin) -> Result<Json<Value>> {
    Ok(Json(app.0.auth.invites(&app.0.public_base_url).await?))
}

async fn revoke_invite(State(app): State<App>, Admin(c): Admin, Path(id): Path<String>) -> Result<StatusCode> {
    app.0.auth.revoke_invite(&c.user.id, &id, &c.ip).await?;
    Ok(StatusCode::NO_CONTENT)
}

/* ---- handlers: photo search ---- */

async fn photo_list(State(app): State<App>, Settled(c): Settled, q: Params) -> Result<Json<photos::Page>> {
    let limit = usize::try_from(number(&q, "limit", 0)).ok().filter(|n| (1..=photos::MAX_PAGE).contains(n)).unwrap_or(photos::MAX_PAGE);
    Ok(Json(app.0.photos.list(&c.user.id, q.get("after").cloned().unwrap_or_default(), limit).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PhotoBody {
    #[serde(default)]
    items: Option<Vec<Entry>>,
    #[serde(default)]
    remove: Option<Vec<String>>,
}

async fn photo_save(State(app): State<App>, Settled(c): Settled, Body_(b): Body_<PhotoBody>) -> Result<StatusCode> {
    app.0.photos.save(&c.user.id, b.items.unwrap_or_default(), b.remove.unwrap_or_default()).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn photo_forget(State(app): State<App>, Settled(c): Settled) -> Result<StatusCode> {
    app.0.photos.forget_faces(&c.user.id).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn photo_state(State(app): State<App>, Settled(c): Settled) -> Result<Json<Box<RawValue>>> {
    Ok(Json(app.0.photos.state(&c.user.id).await?))
}

async fn photo_save_state(State(app): State<App>, Settled(c): Settled, Body_(b): Body_<Box<RawValue>>) -> Result<StatusCode> {
    app.0.photos.save_state(&c.user.id, b).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn photo_model(State(app): State<App>, _: Settled) -> Json<Value> {
    Json(app.0.photos.model_status())
}

async fn photo_download(State(app): State<App>, Settled(c): Settled) -> Result<Response> {
    if !c.user.admin {
        return Err(Error::Forbidden);
    }
    app.0.photos.start_download();
    Ok((StatusCode::ACCEPTED, Json(app.0.photos.model_status())).into_response())
}

async fn photo_file(State(app): State<App>, _: Settled, Path(name): Path<String>) -> Result<Response> {
    let file = tokio::fs::File::open(app.0.photos.model_path(&name)?).await.map_err(|_| Error::NotFound)?;
    let len = file.metadata().await.map_err(|e| Error::internal(e.to_string()))?.len();
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
            (header::CONTENT_LENGTH, len.to_string()),
            (header::CACHE_CONTROL, "private, max-age=31536000".to_owned()),
        ],
        Body::from_stream(tokio_util::io::ReaderStream::with_capacity(file, 1 << 16)),
    )
        .into_response())
}
