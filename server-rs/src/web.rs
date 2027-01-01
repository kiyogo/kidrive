//! The web interface: the exported Next.js build, from a directory or from
//! inside this binary.

use std::path::{Component, Path, PathBuf};

use axum::{
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "../web-client/out"]
#[allow_missing = true]
struct Built;

pub async fn serve(dir: Option<&PathBuf>, path: &str) -> Response {
    let clean = path.trim_start_matches('/');
    let clean = if clean.is_empty() { "index.html" } else { clean };
    if let Some(r) = load(dir, clean).await {
        return r;
    }
    // a missing script must be a 404, or the browser tries to run the page
    if clean.contains('.') && !clean.ends_with(".html") {
        return StatusCode::NOT_FOUND.into_response();
    }
    match load(dir, "index.html").await {
        Some(r) => r,
        None => (
            StatusCode::NOT_FOUND,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            "Chưa có giao diện web. Chạy `pnpm build` trong web-client rồi build lại, hoặc đặt WEB_DIR.\n",
        )
            .into_response(),
    }
}

async fn load(dir: Option<&PathBuf>, name: &str) -> Option<Response> {
    let body = match dir {
        Some(d) => {
            // plain names only: nothing that climbs out of the directory
            if !Path::new(name).components().all(|c| matches!(c, Component::Normal(_))) {
                return None;
            }
            tokio::fs::read(d.join(name)).await.ok()?
        }
        None => Built::get(name)?.data.into_owned(),
    };
    // Next.js puts a hash in these names, so their content can never change
    let cache = if name.starts_with("_next/static/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    let mime = if mime.type_() == "text" { format!("{mime}; charset=utf-8") } else { mime.to_string() };
    Some(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache.to_owned())], body).into_response())
}
