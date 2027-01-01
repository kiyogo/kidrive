//! What photo search knows about each account's pictures, and the model files.
//!
//! This server never looks inside a picture. See migration 0005.

use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};
use sha2::{Digest, Sha256};

use crate::{
    db::{Db, hex, none, now_ms},
    error::{Error, Result},
};

pub const MAX_PAGE: usize = 1000;
const MAX_BATCH: usize = 100;
const MAX_ROW: usize = 256 << 10;
const MAX_STATE: usize = 512 << 10;
const MAX_ROWS: i64 = 500_000;
const MAX_MODEL: u64 = 400 << 20;
pub const MODEL_SOURCE: &str = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/";
/// Names are looked up here, never joined onto a path as given.
const MODELS: [(&str, &str); 2] = [("clip-image.onnx", "vision_model_quantized.onnx"), ("clip-text.onnx", "text_model_quantized.onnx")];

/// One picture's row. The data is opaque: only clients read it.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub node_id: String,
    pub data: Box<RawValue>,
}

#[derive(Serialize)]
pub struct Page {
    items: Vec<Entry>,
    has_more: bool,
}

#[derive(Clone)]
pub struct Photos {
    db: Db,
    models: Arc<Models>,
}

struct Models {
    dir: PathBuf,
    source: String,
    busy: AtomicBool,
    failed: AtomicBool,
    done: AtomicU64,
}

fn object(data: &RawValue, limit: usize) -> bool {
    data.get().len() <= limit && serde_json::from_str::<serde_json::Map<String, Value>>(data.get()).is_ok()
}

impl Photos {
    pub fn new(db: Db, dir: PathBuf, source: &str) -> Self {
        Self { db, models: Arc::new(Models { dir, source: source.into(), busy: false.into(), failed: false.into(), done: 0.into() }) }
    }

    pub async fn list(&self, user: &str, after: String, limit: usize) -> Result<Page> {
        let user = user.to_owned();
        self.db
            .read(move |c| {
                let mut s =
                    c.prepare("SELECT node_id, data FROM photo_index WHERE user_id = ? AND node_id > ? ORDER BY node_id LIMIT ?")?;
                let mut rows = s.query(params![user, after, limit as i64])?;
                let mut items = Vec::new();
                while let Some(r) = rows.next()? {
                    let data = RawValue::from_string(r.get(1)?).map_err(|e| Error::internal(format!("photo row: {e}")))?;
                    items.push(Entry { node_id: r.get(0)?, data });
                }
                Ok(Page { has_more: items.len() == limit, items })
            })
            .await
    }

    /// Writes and removes rows together. Repeating a request changes nothing.
    pub async fn save(&self, user: &str, put: Vec<Entry>, remove: Vec<String>) -> Result<()> {
        let bad = |e: &Entry| e.node_id.is_empty() || e.node_id.len() > 2048 || !object(&e.data, MAX_ROW);
        if put.len() > MAX_BATCH || remove.len() > MAX_PAGE || put.iter().any(bad) {
            return Err(Error::PhotoIndexInvalid);
        }
        let user = user.to_owned();
        self.db
            .write(move |tx| {
                let count: i64 = tx.query_row("SELECT COUNT(*) FROM photo_index WHERE user_id = ?", [&user], |r| r.get(0))?;
                if count + put.len() as i64 > MAX_ROWS {
                    return Err(Error::PhotoIndexInvalid);
                }
                let mut del = tx.prepare("DELETE FROM photo_index WHERE user_id = ? AND node_id = ?")?;
                for id in &remove {
                    del.execute(params![user, id])?;
                }
                let mut set = tx.prepare(
                    "INSERT INTO photo_index (user_id, node_id, data, updated_at) VALUES (?, ?, ?, ?)
                ON CONFLICT (user_id, node_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
                )?;
                for e in &put {
                    set.execute(params![user, e.node_id, e.data.get(), now_ms()])?;
                }
                Ok(())
            })
            .await
    }

    pub async fn state(&self, user: &str) -> Result<Box<RawValue>> {
        let user = user.to_owned();
        self.db
            .read(move |c| {
                let data: Option<String> =
                    c.query_row("SELECT data FROM photo_state WHERE user_id = ?", [user], |r| r.get(0)).map(Some).or_else(none)?;
                RawValue::from_string(data.unwrap_or_else(|| "{}".into())).map_err(|e| Error::internal(format!("photo state: {e}")))
            })
            .await
    }

    pub async fn save_state(&self, user: &str, data: Box<RawValue>) -> Result<()> {
        if !object(&data, MAX_STATE) {
            return Err(Error::PhotoIndexInvalid);
        }
        let user = user.to_owned();
        self.db
            .write(move |tx| {
                tx.execute(
                    "INSERT INTO photo_state (user_id, data, updated_at) VALUES (?, ?, ?)
                ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
                    params![user, data.get(), now_ms()],
                )?;
                Ok(())
            })
            .await
    }

    /// Removes every face, group and name in one step, so that turning the
    /// feature off does not depend on a client working through the library.
    pub async fn forget_faces(&self, user: &str) -> Result<()> {
        let user = user.to_owned();
        self.db.write(move |tx| {
            tx.execute("UPDATE photo_index SET data = json_remove(data, '$.faces') WHERE user_id = ?", [&user])?;
            tx.execute("UPDATE photo_state SET data = json_set(json_remove(data, '$.people', '$.notSame'), '$.faces', json('false')) WHERE user_id = ?", [&user])?;
            Ok(())
        }).await
    }

    /* ---- model files ---- */

    pub fn model_status(&self) -> Value {
        let m = &self.models;
        json!({ "ready": m.ready(), "downloading": m.busy.load(Relaxed), "done_bytes": m.done.load(Relaxed), "failed": m.failed.load(Relaxed) })
    }

    /// Starts fetching the model. The caller has checked this is an admin,
    /// because it makes the server reach out to the internet.
    pub fn start_download(&self) {
        let m = self.models.clone();
        if m.ready() || m.busy.swap(true, Relaxed) {
            return;
        }
        m.failed.store(false, Relaxed);
        m.done.store(0, Relaxed);
        tokio::task::spawn_blocking(move || {
            let out =
                MODELS.iter().filter(|(name, _)| !m.dir.join(name).is_file()).try_for_each(|(name, upstream)| m.fetch(name, upstream));
            if let Err(e) = &out {
                tracing::warn!(error = e, "could not download the photo search model");
            }
            m.failed.store(out.is_err(), Relaxed);
            m.busy.store(false, Relaxed);
        });
    }

    pub fn model_path(&self, name: &str) -> Result<PathBuf> {
        MODELS.iter().find(|(n, _)| *n == name).map(|(n, _)| self.models.dir.join(n)).filter(|p| p.is_file()).ok_or(Error::NotFound)
    }
}

impl Models {
    fn ready(&self) -> bool {
        MODELS.iter().all(|(n, _)| self.dir.join(n).is_file())
    }

    /// Downloads beside the target and renames, so half a file is never taken
    /// for the model.
    fn fetch(&self, name: &str, upstream: &str) -> std::result::Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(20)))
            .timeout_global(Some(Duration::from_secs(7200)))
            .build()
            .into();
        let mut url = format!("{}{upstream}", self.source);
        let mut want = None;
        let mut res = None;
        for _ in 0..6 {
            let r = agent.get(&url).call().map_err(|e| e.to_string())?;
            let head = |k: &str| r.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_owned);
            // the checksum is on the redirect, not on the file it leads to
            if let Some(tag) = head("x-linked-etag")
                .map(|t| t.trim_matches('"').to_owned())
                .filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                want = Some(tag.to_lowercase());
            }
            if !r.status().is_redirection() {
                res = Some(r);
                break;
            }
            let next = resolve(&url, &head("location").ok_or("a redirect led nowhere")?);
            if url.starts_with("https://") && !next.starts_with("https://") {
                return Err("refusing to leave https".into());
            }
            url = next;
        }
        let mut res = res.ok_or("too many redirects")?;
        if res.status() != 200 {
            return Err(format!("the model source answered {}", res.status()));
        }
        let part = self.dir.join(format!("{name}.part"));
        let out = self
            .save(&mut res.body_mut().as_reader(), &part, want.as_deref())
            .and_then(|()| fs::rename(&part, self.dir.join(name)).map_err(|e| e.to_string()));
        if out.is_err() {
            let _ = fs::remove_file(&part);
        }
        out
    }

    fn save(&self, from: &mut dyn Read, part: &Path, want: Option<&str>) -> std::result::Result<(), String> {
        let mut file = fs::File::create(part).map_err(|e| e.to_string())?;
        let (mut sum, mut buf, mut total) = (Sha256::new(), vec![0u8; 1 << 16], 0u64);
        loop {
            let n = from.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > MAX_MODEL {
                return Err("the model is larger than expected".into());
            }
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            sum.update(&buf[..n]);
            self.done.fetch_add(n as u64, Relaxed);
        }
        file.sync_all().map_err(|e| e.to_string())?;
        match want {
            Some(w) if hex(&sum.finalize()) != w => Err("the model does not match its checksum".into()),
            _ => Ok(()),
        }
    }
}

fn resolve(base: &str, location: &str) -> String {
    if location.contains("://") {
        return location.to_owned();
    }
    let host_end = base.find("://").map_or(0, |i| i + 3);
    let root = base[host_end..].find('/').map_or(base.len(), |i| host_end + i);
    if location.starts_with('/') {
        format!("{}{location}", &base[..root])
    } else {
        format!("{}/{location}", &base[..base.rfind('/').unwrap_or(root).max(root)])
    }
}
