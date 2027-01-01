//! SQLite access: one writer, a few readers, and the schema.
//!
//! The migrations are the Go server's own files, recorded in the same table
//! with the same checksums, so either server can open a database the other made.

use std::{
    path::Path,
    sync::{Arc, Condvar, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior, params};
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};

const MIGRATIONS: [(&str, &str); 5] = [
    ("0001_init.sql", include_str!("../../server/migrations/0001_init.sql")),
    ("0002_media_metadata.sql", include_str!("../../server/migrations/0002_media_metadata.sql")),
    ("0003_storage_datasets_shares.sql", include_str!("../../server/migrations/0003_storage_datasets_shares.sql")),
    ("0004_users_dataset_permissions.sql", include_str!("../../server/migrations/0004_users_dataset_permissions.sql")),
    ("0005_photo_index.sql", include_str!("../../server/migrations/0005_photo_index.sql")),
];
const READERS: usize = 4;

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

pub fn hash_token(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Clone)]
pub struct Db(Arc<Inner>);

struct Inner {
    writer: Mutex<Connection>,
    readers: Mutex<Vec<Connection>>,
    free: Condvar,
}

fn tune(c: &Connection) -> rusqlite::Result<()> {
    c.busy_timeout(std::time::Duration::from_secs(10))?;
    c.execute_batch("PRAGMA foreign_keys=1; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8000;")
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| Error::internal(format!("create {}: {e}", dir.display())))?;
        }
        let mut writer = Connection::open(path)?;
        tune(&writer)?;
        writer.pragma_update(None, "journal_mode", "WAL")?;
        migrate(&mut writer)?;
        let readers = (0..READERS)
            .map(|_| {
                let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
                tune(&c)?;
                c.pragma_update(None, "query_only", 1)?;
                Ok(c)
            })
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self(Arc::new(Inner { writer: Mutex::new(writer), readers: Mutex::new(readers), free: Condvar::new() })))
    }

    /// Runs `f` on a connection that cannot write.
    pub async fn read<T: Send + 'static>(&self, f: impl FnOnce(&Connection) -> Result<T> + Send + 'static) -> Result<T> {
        let db = self.0.clone();
        blocking(move || {
            let mut pool = lock(&db.readers);
            let conn = loop {
                match pool.pop() {
                    Some(c) => break c,
                    None => pool = db.free.wait(pool).unwrap_or_else(|e| e.into_inner()),
                }
            };
            drop(pool);
            // returned on every path, or a panic in f would shrink the pool
            let lent = Lent { conn: Some(conn), db: &db };
            f(lent.conn.as_ref().unwrap())
        })
        .await
    }

    /// Runs `f` in one transaction. An error rolls all of it back.
    pub async fn write<T: Send + 'static>(&self, f: impl FnOnce(&Transaction) -> Result<T> + Send + 'static) -> Result<T> {
        let db = self.0.clone();
        blocking(move || {
            let mut conn = lock(&db.writer);
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let out = f(&tx)?;
            tx.commit()?;
            Ok(out)
        })
        .await
    }
}

struct Lent<'a> {
    conn: Option<Connection>,
    db: &'a Inner,
}

impl Drop for Lent<'_> {
    fn drop(&mut self) {
        lock(&self.db.readers).extend(self.conn.take());
        self.db.free.notify_one();
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    // a panic mid transaction has already rolled back, so the value is sound
    m.lock().unwrap_or_else(|e| e.into_inner())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| Error::internal(format!("database task failed: {e}")))?
}

fn migrate(conn: &mut Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)",
    )?;
    for (name, body) in MIGRATIONS {
        // checked inside the write lock, so two servers starting together
        // cannot both decide to apply it
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let sum = hash_token(body);
        let applied: Option<String> =
            tx.query_row("SELECT checksum FROM schema_migrations WHERE name = ?", [name], |r| r.get(0)).map(Some).or_else(none)?;
        match applied {
            Some(s) if s == sum => continue,
            Some(_) => return Err(Error::internal(format!("migration {name} changed after it was applied, refusing to continue"))),
            None => {}
        }
        for statement in body.split(';') {
            let sql: String = statement.lines().filter(|l| !l.trim_start().starts_with("--")).collect::<Vec<_>>().join("\n");
            if sql.trim().is_empty() {
                continue;
            }
            match tx.execute_batch(&sql) {
                Err(e) if e.to_string().to_lowercase().contains("duplicate column name") => {}
                other => other?,
            }
        }
        tx.execute("INSERT INTO schema_migrations (name, checksum, applied_at) VALUES (?, ?, ?)", params![name, sum, now_ms()])?;
        tx.commit()?;
        tracing::info!(name, "migration applied");
    }
    Ok(())
}

/// Turns "no such row" into `None`, leaving real failures alone.
pub fn none<T>(e: rusqlite::Error) -> rusqlite::Result<Option<T>> {
    match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        e => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn opens_twice_and_rolls_back_on_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db/x.sqlite");
        drop(Db::open(&path).unwrap());
        let db = Db::open(&path).unwrap();
        let count = |db: Db| async move {
            db.read(|c| Ok(c.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get::<_, i64>(0))?)).await.unwrap()
        };
        assert_eq!(count(db.clone()).await, 5);
        let failed = db
            .write(|tx| -> Result<()> {
                tx.execute("DELETE FROM schema_migrations", [])?;
                Err(Error::NotFound)
            })
            .await;
        assert!(failed.is_err());
        assert_eq!(count(db.clone()).await, 5);
        assert!(db.read(|c| Ok(c.execute("DELETE FROM schema_migrations", [])?)).await.is_err(), "a reader wrote");
    }

    #[tokio::test]
    async fn a_panic_gives_its_connection_back() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("x.sqlite")).unwrap();
        for _ in 0..READERS + 1 {
            assert!(db.read(|_| -> Result<()> { panic!("on purpose") }).await.is_err());
        }
        db.read(|_| Ok(())).await.unwrap();
    }
}
