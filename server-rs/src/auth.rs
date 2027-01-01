//! Accounts, sessions and the second factor.
//!
//! Signing in, and anything that changes a password, is still answered by the
//! Go server: it also updates the Samba account, and doing half of that would
//! leave somebody unable to open their network drive.

use std::time::Duration;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD},
};
use hmac::{Hmac, Mac};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use rand::{Rng, RngCore};
use rusqlite::{Connection, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha1::Sha1;
use subtle::ConstantTimeEq;

use crate::{
    db::{Db, hash_token, none, now_ms},
    error::{Error, Result},
};

const ISSUER: &str = "local-drive";
const RECOVERY_CODES: usize = 8;

#[derive(Clone, Debug, Default)]
pub struct User {
    pub id: String,
    pub email: String,
    pub username: String,
    display_name: String,
    password_hash: String,
    pub must_change_password: bool,
    pub admin: bool,
    quota_bytes: i64,
    quota_bytes_used: i64,
    avatar_seed: String,
    totp_secret: String,
    totp_enabled: bool,
    disabled: bool,
    dataset_permissions: String,
    created_at: i64,
}

const USER_COLUMNS: &str = "id, COALESCE(email,''), username, display_name, password_hash, must_change_password, role, quota_bytes, quota_bytes_used, avatar_seed, COALESCE(totp_secret,''), totp_enabled, COALESCE(disabled_at,0), COALESCE(NULLIF(dataset_permissions,''),'{}'), created_at";

impl User {
    fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            email: r.get(1)?,
            username: r.get(2)?,
            display_name: r.get(3)?,
            password_hash: r.get(4)?,
            must_change_password: r.get(5)?,
            admin: r.get::<_, String>(6)? == "admin",
            quota_bytes: r.get(7)?,
            quota_bytes_used: r.get(8)?,
            avatar_seed: r.get(9)?,
            totp_secret: r.get(10)?,
            totp_enabled: r.get(11)?,
            disabled: r.get::<_, i64>(12)? != 0,
            dataset_permissions: r.get(13)?,
            created_at: r.get(14)?,
        })
    }

    pub fn find(c: &Connection, id: &str) -> Result<Self> {
        c.query_row(&format!("SELECT {USER_COLUMNS} FROM users WHERE id = ?"), [id], Self::from_row)
            .map(Some)
            .or_else(none)?
            .ok_or(Error::NotFound)
    }

    pub fn body(&self) -> Value {
        let mut b = json!({
            "id": self.id, "username": self.username, "role": if self.admin { "admin" } else { "member" },
            "display_name": if self.display_name.is_empty() { &self.username } else { &self.display_name },
            "avatar_seed": self.avatar_seed, "quota_bytes": self.quota_bytes, "quota_bytes_used": self.quota_bytes_used,
            "must_change_password": self.must_change_password, "totp_enabled": self.totp_enabled, "must_enable_totp": false,
            "dataset_permissions": self.dataset_permissions, "disabled": self.disabled, "created_at": self.created_at,
        });
        if !self.email.is_empty() {
            b["email"] = json!(self.email);
        }
        b
    }
}

/* ---- audit ---- */

pub fn audit(tx: &Transaction, user: &str, action: &str, ip: &str, metadata: Value) -> Result<()> {
    tx.execute(
        "INSERT INTO activity_log (id, user_id, node_id, action, metadata_json, ip, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?)",
        params![new_id(), user, action, metadata.to_string(), ip, now_ms()],
    )?;
    Ok(())
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/* ---- tokens ---- */

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Full,
    Pending,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub scope: Scope,
    pub sid: String,
    role: String,
    iss: String,
    pub sub: String,
    exp: i64,
    nbf: i64,
    iat: i64,
    jti: String,
}

#[derive(Clone)]
pub struct Tokens {
    sign: EncodingKey,
    verify: DecodingKey,
    ttl: Duration,
}

impl Tokens {
    pub fn new(secret: &[u8], ttl: Duration) -> Self {
        Self { sign: EncodingKey::from_secret(secret), verify: DecodingKey::from_secret(secret), ttl }
    }

    /// Returns the token and when it expires, in milliseconds.
    pub fn issue(&self, user: &User, session: &str, scope: Scope) -> Result<(String, i64)> {
        let now = now_ms() / 1000;
        let exp = now + self.ttl.as_secs() as i64;
        let claims = Claims {
            scope,
            sid: session.into(),
            role: if user.admin { "admin" } else { "member" }.into(),
            iss: ISSUER.into(),
            sub: user.id.clone(),
            exp,
            nbf: now - 30,
            iat: now,
            jti: session.into(),
        };
        let token = encode(&Header::default(), &claims, &self.sign).map_err(|e| Error::internal(format!("sign token: {e}")))?;
        Ok((token, exp * 1000))
    }

    pub fn parse(&self, raw: &str) -> Option<Claims> {
        let mut v = Validation::default(); // HS256 and nothing else
        v.set_issuer(&[ISSUER]);
        v.set_required_spec_claims(&["exp", "iss", "sub"]);
        v.validate_nbf = true;
        v.leeway = 0;
        decode::<Claims>(raw, &self.verify, &v).ok().map(|d| d.claims).filter(|c| !c.sub.is_empty() && !c.sid.is_empty())
    }
}

pub struct Pair {
    pub access: String,
    pub refresh: String,
    pub expires_at: i64,
    pub session: String,
    pub user: User,
}

/* ---- service ---- */

#[derive(Clone)]
pub struct Auth {
    pub db: Db,
    pub tokens: Tokens,
    pub refresh_ttl: Duration,
}

/// Where a device waiting for approval stands.
pub enum Standing {
    Waiting(String),
    Active(Box<Pair>),
}

impl Auth {
    /// Confirms the session behind a token is still good and loads its owner.
    pub async fn validate(&self, claims: &Claims) -> Result<User> {
        let (uid, sid) = (claims.sub.clone(), claims.sid.clone());
        self.db
            .read(move |c| {
                let (owner, status): (String, String) = c
                    .query_row("SELECT user_id, status FROM sessions WHERE id = ?", [&sid], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map(Some)
                    .or_else(none)?
                    .ok_or(Error::NotFound)?;
                if owner != uid || status == "revoked" || status == "denied" {
                    return Err(Error::SessionInvalid);
                }
                let user = User::find(c, &uid)?;
                if user.disabled { Err(Error::Disabled) } else { Ok(user) }
            })
            .await
    }

    /// Swaps a refresh token for a new pair. Each token works once.
    pub async fn refresh(&self, token: &str) -> Result<Pair> {
        let old = hash_token(token);
        let refresh = random_token(32);
        let (new, ttl) = (hash_token(&refresh), self.refresh_ttl.as_millis() as i64);
        let (user, session) = self
            .db
            .write(move |tx| {
                let (sid, uid, status, expires): (String, String, String, i64) = tx
                    .query_row(
                        "SELECT id, user_id, status, COALESCE(expires_at,0) FROM sessions WHERE refresh_token_hash = ?",
                        [&old],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                    )
                    .map(Some)
                    .or_else(none)?
                    .ok_or(Error::SessionInvalid)?;
                let now = now_ms();
                if status != "active" || (expires != 0 && expires <= now) {
                    return Err(Error::SessionInvalid);
                }
                let user = User::find(tx, &uid)?;
                if user.disabled {
                    return Err(Error::Disabled);
                }
                tx.execute(
                    "UPDATE sessions SET refresh_token_hash = ?, last_seen_at = ?, expires_at = ? WHERE id = ?",
                    params![new, now, now + ttl, sid],
                )?;
                Ok((user, sid))
            })
            .await?;
        self.pair(user, session, refresh)
    }

    fn pair(&self, user: User, session: String, refresh: String) -> Result<Pair> {
        let (access, expires_at) = self.tokens.issue(&user, &session, Scope::Full)?;
        Ok(Pair { access, refresh, expires_at, session, user })
    }

    /// Answers a device polling for approval, handing over its tokens once it
    /// has been let in.
    pub async fn standing(&self, user_id: &str, session: &str) -> Result<Standing> {
        let (uid, sid) = (user_id.to_owned(), session.to_owned());
        let refresh = random_token(32);
        let hashed = hash_token(&refresh);
        let (status, user) = self
            .db
            .write(move |tx| {
                let (owner, status): (String, String) = tx
                    .query_row("SELECT user_id, status FROM sessions WHERE id = ?", [&sid], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map(Some)
                    .or_else(none)?
                    .ok_or(Error::NotFound)?;
                if owner != uid {
                    return Err(Error::Forbidden);
                }
                if status != "active" {
                    return Ok((status, None));
                }
                tx.execute("UPDATE sessions SET refresh_token_hash = ?, last_seen_at = ? WHERE id = ?", params![hashed, now_ms(), sid])?;
                Ok((status, Some(User::find(tx, &uid)?)))
            })
            .await?;
        match user {
            None => Ok(Standing::Waiting(status)),
            Some(u) => Ok(Standing::Active(Box::new(self.pair(u, session.to_owned(), refresh)?))),
        }
    }

    pub async fn logout(&self, user: &str, session: &str, ip: &str) -> Result<()> {
        let (user, session, ip) = (user.to_owned(), session.to_owned(), ip.to_owned());
        self.db
            .write(move |tx| {
                tx.execute(
                    "UPDATE sessions SET status = 'revoked', revoked_at = ?, refresh_token_hash = NULL WHERE id = ? AND user_id = ?",
                    params![now_ms(), session, user],
                )?;
                audit(tx, &user, "auth.logout", &ip, json!({ "session": session }))
            })
            .await
    }

    pub async fn rename(&self, user: &str, name: &str) -> Result<User> {
        let (user, name) = (user.to_owned(), name.trim().to_owned());
        if name.is_empty() || name.len() > 64 {
            return Err(Error::Said("auth: a display name must be 1 to 64 characters"));
        }
        self.db
            .write(move |tx| {
                tx.execute("UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?", params![name, now_ms(), user])?;
                User::find(tx, &user)
            })
            .await
    }

    /* ---- second factor ---- */

    pub async fn begin_totp(&self, user: &str) -> Result<Value> {
        let user = user.to_owned();
        self.db.write(move |tx| {
            let u = User::find(tx, &user)?;
            if u.totp_enabled {
                return Err(Error::Said("auth: two-factor is already on for this account"));
            }
            let server: String = tx.query_row("SELECT server_name FROM server_settings WHERE id = 1", [], |r| r.get(0))?;
            let mut raw = [0u8; 20];
            rand::rng().fill_bytes(&mut raw);
            let secret = base32(&raw);
            let codes: Vec<String> = (0..RECOVERY_CODES).map(|_| random_code(3)).collect();
            let hashes: Vec<String> = codes.iter().map(|c| hash_token(c)).collect();
            tx.execute("UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_recovery_json = ?, updated_at = ? WHERE id = ?",
                params![secret, json!(hashes).to_string(), now_ms(), user])?;
            let (issuer, name) = (escape(&server), escape(&u.username));
            Ok(json!({
                "secret": secret, "recovery_codes": codes,
                "otpauth_url": format!("otpauth://totp/{issuer}:{name}?algorithm=SHA1&digits=6&issuer={issuer}&period=30&secret={secret}"),
            }))
        }).await
    }

    pub async fn confirm_totp(&self, user: &str, code: &str, ip: &str) -> Result<()> {
        let (user, code, ip) = (user.to_owned(), code.trim().to_owned(), ip.to_owned());
        self.db
            .write(move |tx| {
                let u = User::find(tx, &user)?;
                if u.totp_secret.is_empty() {
                    return Err(Error::Said("auth: start two-factor setup first"));
                }
                if !totp_valid(&u.totp_secret, &code, now_ms() / 1000) {
                    return Err(Error::TotpInvalid);
                }
                tx.execute("UPDATE users SET totp_enabled = 1, updated_at = ? WHERE id = ?", params![now_ms(), user])?;
                audit(tx, &user, "auth.totp_enabled", &ip, json!({}))
            })
            .await
    }

    pub async fn disable_totp(&self, user: &str, password: String, ip: &str) -> Result<()> {
        let (user, ip) = (user.to_owned(), ip.to_owned());
        // the hash is slow on purpose, so it runs before the write lock is taken
        let id = user.clone();
        if !self.db.read(move |c| Ok(verify_password(&User::find(c, &id)?.password_hash, &password))).await? {
            return Err(Error::Credentials);
        }
        self.db
            .write(move |tx| {
                tx.execute(
                    "UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_recovery_json = NULL, updated_at = ? WHERE id = ?",
                    params![now_ms(), user],
                )?;
                audit(tx, &user, "auth.totp_disabled", &ip, json!({}))
            })
            .await
    }

    /* ---- lists ---- */

    /// Names and avatars only. Every account may read this.
    pub async fn directory(&self, query: &str) -> Result<Value> {
        let like = format!("%{}%", query.trim());
        self.db
            .read(move |c| {
                let mut s = c.prepare(
                    "SELECT id, COALESCE(NULLIF(display_name,''), username), avatar_seed FROM users
                WHERE disabled_at IS NULL AND (username LIKE ?1 OR display_name LIKE ?1)
                ORDER BY display_name COLLATE NOCASE, username COLLATE NOCASE LIMIT 500",
                )?;
                let list = s
                    .query_map([like], |r| {
                        Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "avatar_seed": r.get::<_, String>(2)? }))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(json!({ "users": list }))
            })
            .await
    }

    pub async fn sessions(&self, user: &str, current: &str) -> Result<Value> {
        let (user, current) = (user.to_owned(), current.to_owned());
        let list = self
            .db
            .read(move |c| session_list(c, "user_id = ? AND status != 'denied' ORDER BY last_seen_at DESC", &[&user], &current))
            .await?;
        Ok(json!({ "sessions": list }))
    }

    /// Devices waiting to be let in: one account's, or everybody's for an admin.
    pub async fn pending(&self, user: Option<&str>) -> Result<Value> {
        let user = user.map(str::to_owned);
        let list = self
            .db
            .read(move |c| match &user {
                Some(u) => session_list(c, "status = 'pending' AND user_id = ? ORDER BY created_at DESC", &[u], ""),
                None => session_list(c, "status = 'pending' ORDER BY created_at DESC", &[], ""),
            })
            .await?;
        Ok(json!({ "devices": list }))
    }

    /// An account's own activity. The Go server reads an `all` flag for admins
    /// and then filters by account anyway, so it has never done anything.
    pub async fn activity(&self, user: &str, node: String, action: String, limit: i64, before: i64) -> Result<Value> {
        let who = user.to_owned();
        let take = if (1..=200).contains(&limit) { limit } else { 50 };
        self.db.read(move |c| {
            let mut s = c.prepare("SELECT id, COALESCE(user_id,''), COALESCE(node_id,''), action, metadata_json, created_at FROM activity_log
                WHERE user_id = ?1 AND (?2 = '' OR node_id = ?2) AND (?3 = '' OR action = ?3) AND (?4 <= 0 OR created_at < ?4)
                ORDER BY created_at DESC LIMIT ?5")?;
            let list = s.query_map(params![who, node, action, before, take], |r| {
                let meta: String = r.get(4)?;
                Ok(json!({
                    "id": r.get::<_, String>(0)?, "user_id": r.get::<_, String>(1)?, "node_id": r.get::<_, String>(2)?, "action": r.get::<_, String>(3)?,
                    "metadata": serde_json::from_str::<Map<String, Value>>(&meta).unwrap_or_default(), "created_at": r.get::<_, i64>(5)?,
                }))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            let next = list.last().map_or(json!(0), |e| e["created_at"].clone());
            Ok(json!({ "has_more": list.len() as i64 == limit, "activity": list, "limit": limit, "next_cursor": next }))
        }).await
    }

    /* ---- invites ---- */

    pub async fn create_invite(&self, admin: &str, label: &str, expires_at: i64, ip: &str, base: &str) -> Result<Value> {
        let (admin, label, ip, base) = (admin.to_owned(), label.trim().to_owned(), ip.to_owned(), base.to_owned());
        if label.len() > 64 {
            return Err(Error::Said("auth: a label may be at most 64 characters"));
        }
        self.db
            .write(move |tx| {
                let id = new_id();
                tx.execute(
                    "INSERT INTO invites (id, code, label, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, NULLIF(?,0), ?)",
                    params![id, random_code(2), label, admin, expires_at, now_ms()],
                )?;
                audit(tx, &admin, "invite.created", &ip, json!({ "invite_id": id, "label": label }))?;
                Ok(tx.query_row(&format!("SELECT {INVITE_COLUMNS} FROM invites WHERE id = ?"), [&id], |r| invite_body(r, &base))?)
            })
            .await
    }

    pub async fn invites(&self, base: &str) -> Result<Value> {
        let base = base.to_owned();
        self.db
            .read(move |c| {
                let mut s = c.prepare(&format!("SELECT {INVITE_COLUMNS} FROM invites ORDER BY created_at DESC LIMIT 200"))?;
                let list = s.query_map([], |r| invite_body(r, &base))?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(json!({ "invites": list }))
            })
            .await
    }

    pub async fn revoke_invite(&self, admin: &str, id: &str, ip: &str) -> Result<()> {
        let (admin, id, ip) = (admin.to_owned(), id.to_owned(), ip.to_owned());
        self.db
            .write(move |tx| {
                if tx.execute(
                    "UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL",
                    params![now_ms(), id],
                )? == 0
                {
                    return Err(Error::NotFound);
                }
                audit(tx, &admin, "invite.revoked", &ip, json!({ "invite_id": id }))
            })
            .await
    }

    pub async fn check_invite(&self, code: &str) -> Result<Value> {
        let code = code.trim().to_uppercase();
        self.db
            .read(move |c| {
                let inv = c
                    .query_row(&format!("SELECT {INVITE_COLUMNS} FROM invites WHERE code = ?"), [code], |r| invite_body(r, ""))
                    .map(Some)
                    .or_else(none)?
                    .filter(|i| i["usable"] == true)
                    .ok_or(Error::InviteInvalid)?;
                Ok(json!({ "valid": true, "label": inv["label"], "expires_at": inv["expires_at"] }))
            })
            .await
    }
}

const INVITE_COLUMNS: &str =
    "id, code, label, COALESCE(expires_at,0), COALESCE(used_by,''), COALESCE(used_at,0), COALESCE(revoked_at,0), created_at";

fn invite_body(r: &Row, base: &str) -> rusqlite::Result<Value> {
    let (code, expires, used, revoked): (String, i64, i64, i64) = (r.get(1)?, r.get(3)?, r.get(5)?, r.get(6)?);
    let link = format!("{base}/invite/{code}");
    Ok(json!({
        "id": r.get::<_, String>(0)?, "code": code, "label": r.get::<_, String>(2)?, "link": link, "qr_payload": link,
        "expires_at": expires, "used_by": r.get::<_, String>(4)?, "used_at": used, "revoked_at": revoked, "created_at": r.get::<_, i64>(7)?,
        "usable": revoked == 0 && used == 0 && (expires == 0 || expires > now_ms()),
    }))
}

fn session_list(c: &Connection, filter: &str, args: &[&dyn rusqlite::ToSql], current: &str) -> Result<Vec<Value>> {
    let mut s = c.prepare(&format!("SELECT id, user_id, device_name, platform, status, ip, created_at, last_seen_at, COALESCE(approved_at,0) FROM sessions WHERE {filter}"))?;
    Ok(s.query_map(args, |r| {
        let id: String = r.get(0)?;
        Ok(json!({
            "current": !current.is_empty() && id == current, "id": id, "user_id": r.get::<_, String>(1)?, "device_name": r.get::<_, String>(2)?,
            "platform": r.get::<_, String>(3)?, "status": r.get::<_, String>(4)?, "ip": r.get::<_, String>(5)?,
            "created_at": r.get::<_, i64>(6)?, "last_seen_at": r.get::<_, i64>(7)?, "approved_at": r.get::<_, i64>(8)?,
        }))
    })?.collect::<rusqlite::Result<Vec<_>>>()?)
}

/* ---- secrets ---- */

fn random_token(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::rng().fill_bytes(&mut b);
    URL_SAFE_NO_PAD.encode(b)
}

/// Readable aloud: no 0, O, 1 or I. Three groups give `ABCD-EFGH-JKLM`.
fn random_code(groups: usize) -> String {
    const LETTERS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut rng = rand::rng();
    (0..groups)
        .map(|_| (0..4).map(|_| LETTERS[rng.random_range(0..LETTERS.len())] as char).collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

/// Checks a password against `$argon2id$v=19$m=…,t=…,p=…$salt$key`.
fn verify_password(encoded: &str, password: &str) -> bool {
    let check = || {
        let p: Vec<&str> = encoded.split('$').collect();
        let [_, "argon2id", "v=19", cost, salt, key] = p[..] else { return None };
        let mut n = cost.split(',').map(|kv| kv.split_once('=').and_then(|(_, v)| v.parse::<u32>().ok()));
        let (m, t, lanes) = (n.next()??, n.next()??, n.next()??);
        let (salt, want) = (STANDARD_NO_PAD.decode(salt).ok()?, STANDARD_NO_PAD.decode(key).ok()?);
        let mut got = vec![0u8; want.len()];
        Argon2::new(Algorithm::Argon2id, Version::V0x13, Params::new(m, t, lanes, Some(want.len())).ok()?)
            .hash_password_into(password.as_bytes(), &salt, &mut got)
            .ok()?;
        Some(bool::from(got.ct_eq(&want)))
    };
    check().unwrap_or(false)
}

const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn base32(bytes: &[u8]) -> String {
    let (mut out, mut acc, mut bits) = (String::new(), 0u32, 0);
    for b in bytes {
        acc = (acc << 8) | u32::from(*b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(BASE32[(acc >> bits) as usize & 31] as char);
        }
    }
    if bits > 0 {
        out.push(BASE32[(acc << (5 - bits)) as usize & 31] as char);
    }
    out
}

fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0);
    for c in text.trim().trim_end_matches('=').to_ascii_uppercase().bytes() {
        acc = (acc << 5) | BASE32.iter().position(|l| *l == c)? as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

fn totp_code(key: &[u8], step: i64) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(key).expect("hmac takes a key of any length");
    mac.update(&(step as u64).to_be_bytes());
    let h = mac.finalize().into_bytes();
    let at = (h[19] & 15) as usize;
    let n = u32::from_be_bytes([h[at] & 127, h[at + 1], h[at + 2], h[at + 3]]);
    format!("{:06}", n % 1_000_000)
}

/// Accepts the current code and the ones either side, for a clock slightly out.
fn totp_valid(secret: &str, code: &str, now: i64) -> bool {
    let Some(key) = base32_decode(secret) else { return false };
    (-1..=1).fold(false, |ok, skew| ok | bool::from(totp_code(&key, now / 30 + skew).as_bytes().ct_eq(code.as_bytes())))
}

fn escape(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn totp_matches_rfc_6238() {
        let secret = base32(b"12345678901234567890");
        assert_eq!(base32_decode(&secret).unwrap(), b"12345678901234567890");
        // the last six digits of the RFC's eight digit examples
        for (at, code) in [(59, "287082"), (1_111_111_109, "081804"), (20_000_000_000, "353130")] {
            assert!(totp_valid(&secret, code, at));
            assert!(totp_valid(&secret, code, at + 30), "one step late");
            assert!(!totp_valid(&secret, code, at + 90), "three steps late");
        }
        assert!(!totp_valid(&secret, "", 59));
    }

    #[test]
    fn tokens_reject_tampering_age_and_strangers() {
        let user = User { id: "u".into(), ..Default::default() };
        let t = Tokens::new(&[7; 32], Duration::from_secs(60));
        let (raw, _) = t.issue(&user, "s", Scope::Full).unwrap();
        assert_eq!(t.parse(&raw).unwrap().sid, "s");
        assert!(Tokens::new(&[8; 32], Duration::from_secs(60)).parse(&raw).is_none());
        assert!(t.parse(&format!("{}x", raw)).is_none());
        let none_alg = format!("{}.{}.", URL_SAFE_NO_PAD.encode(r#"{"alg":"none","typ":"JWT"}"#), raw.split('.').nth(1).unwrap());
        assert!(t.parse(&none_alg).is_none());
        let old = Tokens::new(&[7; 32], Duration::ZERO).issue(&user, "s", Scope::Full).unwrap().0;
        std::thread::sleep(Duration::from_millis(1100));
        assert!(t.parse(&old).is_none());
    }

    #[test]
    fn a_damaged_hash_is_a_wrong_password_not_a_crash() {
        for bad in ["", "$argon2id$v=19$m=0,t=0,p=0$$", "$argon2id$v=19$m=x$YQ$YQ", "$bcrypt$x"] {
            assert!(!verify_password(bad, "x"), "{bad}");
        }
    }
}
