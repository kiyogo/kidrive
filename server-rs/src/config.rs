//! Configuration, read from the same variables and defaults as the Go server
//! so an existing install needs no change.

use std::{
    collections::BTreeMap,
    env, fs, io,
    net::SocketAddr,
    path::{Path, PathBuf},
    time::Duration,
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::RngCore;

const SECRETS_FILE: &str = "secrets.env";
const SECRET_KEYS: [&str; 3] = ["JWT_SECRET", "MOUNT_HELPER_SHARED_SECRET", "LAN_DISCOVERY_SHARED_SECRET"];

/// Where requests this server does not handle yet are sent.
#[derive(Clone, Debug, PartialEq)]
pub enum Legacy {
    /// Nothing behind this server. An unported route answers 501.
    None,
    /// A Go server somebody else runs.
    Url(String),
    /// A Go server this process starts and stops.
    Binary(PathBuf),
}

#[derive(Clone, Debug)]
pub struct Config {
    pub listen: Vec<SocketAddr>,
    pub db_path: PathBuf,
    pub jwt_secret: Vec<u8>,
    pub access_ttl: Duration,
    pub refresh_ttl: Duration,
    pub public_base_url: String,
    pub cors_origins: Vec<String>,
    pub web_dir: Option<PathBuf>,
    pub legacy: Legacy,
}

fn var(key: &str) -> Option<String> {
    env::var(key).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

impl Config {
    pub fn load() -> Result<Self, String> {
        let mut problems = Vec::new();
        if var("LD_DOMAIN").is_some() {
            problems.push("LD_DOMAIN is set, and this server cannot issue certificates yet. Put a proxy in front, or keep running the Go server directly".to_owned());
        }
        let api = address(&["LISTEN_ADDR", "LOCALDRIVE_PORT", "PORT"], 9683, &mut problems);
        let web = address(&["WEB_LISTEN_ADDR", "LOCALDRIVE_WEB_PORT", "WEB_PORT"], 5437, &mut problems);
        let mut listen = vec![api];
        if web != api {
            listen.push(web);
        }

        let db_path = var("DB_PATH")
            .or_else(|| var("LOCALDRIVE_DATABASE_PATH"))
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir().join("db").join("localdrive.sqlite"));
        let db_path = std::path::absolute(&db_path).unwrap_or(db_path);

        let access_ttl = duration("ACCESS_TOKEN_TTL", 24 * 3600, &mut problems);
        if access_ttl < Duration::from_secs(60) || access_ttl > Duration::from_secs(30 * 86400) {
            problems.push("ACCESS_TOKEN_TTL must be between 1m and 30d".into());
        }
        let refresh_ttl = duration("REFRESH_TOKEN_TTL", 30 * 86400, &mut problems);
        if refresh_ttl < Duration::from_secs(3600) {
            problems.push("REFRESH_TOKEN_TTL must be at least 1h".into());
        }

        let mut cors_origins = Vec::new();
        for o in var("CORS_ALLOWED_ORIGINS").unwrap_or_default().split(',').map(str::trim).filter(|o| !o.is_empty()) {
            if o == "*" {
                problems.push("CORS_ALLOWED_ORIGINS may not be a wildcard, list the exact origins".into());
            } else if !o.starts_with("http://") && !o.starts_with("https://") {
                problems.push(format!("CORS_ALLOWED_ORIGINS entry {o:?} must include a scheme"));
            } else {
                cors_origins.push(o.trim_end_matches('/').to_owned());
            }
        }

        let legacy = match (var("LEGACY_URL"), var("LEGACY_BIN")) {
            (Some(_), Some(_)) => {
                problems.push("set LEGACY_URL or LEGACY_BIN, not both".into());
                Legacy::None
            }
            (Some(u), None) if u.starts_with("http://") => Legacy::Url(u.trim_end_matches('/').to_owned()),
            (Some(u), None) => {
                problems.push(format!("LEGACY_URL must start with http://, got {u:?}"));
                Legacy::None
            }
            (None, Some(b)) => Legacy::Binary(b.into()),
            (None, None) => Legacy::None,
        };

        let jwt_secret = match ensure_secrets(db_path.parent().unwrap_or(Path::new("."))) {
            Ok(s) if s.len() < 32 => {
                problems.push(format!("JWT_SECRET must be at least 32 characters, got {}", s.len()));
                Vec::new()
            }
            Ok(s) => s.into_bytes(),
            Err(e) => {
                problems.push(format!("could not prepare the server secrets: {e}"));
                Vec::new()
            }
        };

        if !problems.is_empty() {
            return Err(format!("invalid configuration:\n  - {}", problems.join("\n  - ")));
        }
        Ok(Self {
            listen,
            db_path,
            jwt_secret,
            access_ttl,
            refresh_ttl,
            cors_origins,
            legacy,
            public_base_url: var("PUBLIC_BASE_URL").unwrap_or_default().trim_end_matches('/').to_owned(),
            web_dir: var("WEB_DIR").map(PathBuf::from),
        })
    }
}

/// Mirrors the Go server: beside the binary, unless the environment says.
fn data_dir() -> PathBuf {
    if let Some(d) = var("DATA_DIR").or_else(|| var("LOCALDRIVE_DATA_DIR")) {
        return d.into();
    }
    if let Some(h) = var("LOCALDRIVE_HOME") {
        return Path::new(&h).join("data");
    }
    if Path::new("/.dockerenv").exists() {
        return "/data".into();
    }
    env::current_exe()
        .ok()
        .and_then(|p| p.canonicalize().ok())
        .and_then(|p| Some(p.parent()?.join("data")))
        .unwrap_or_else(|| "data".into())
}

fn address(keys: &[&str], port: u16, problems: &mut Vec<String>) -> SocketAddr {
    let any = SocketAddr::from(([0, 0, 0, 0], port));
    let Some((key, raw)) = keys.iter().find_map(|k| Some((*k, var(k)?))) else { return any };
    parse_address(&raw).unwrap_or_else(|| {
        problems.push(format!("{key} must be a port or an address like 127.0.0.1:9683, got {raw:?}"));
        any
    })
}

/// Accepts `9683`, `:9683` and `127.0.0.1:9683`, as Go's listener does.
fn parse_address(raw: &str) -> Option<SocketAddr> {
    match raw.strip_prefix(':').unwrap_or(raw).parse::<u16>() {
        Ok(port) => Some(([0, 0, 0, 0], port).into()),
        Err(_) => raw.replace("localhost:", "127.0.0.1:").parse().ok(),
    }
}

fn duration(key: &str, default_secs: u64, problems: &mut Vec<String>) -> Duration {
    let Some(raw) = var(key) else { return Duration::from_secs(default_secs) };
    parse_duration(&raw).unwrap_or_else(|| {
        problems.push(format!("{key} must be a duration like 15m, 24h, or 30d, got {raw:?}"));
        Duration::from_secs(default_secs)
    })
}

/// `30d`, or Go's own form: `1h30m`, `15m`, `90s`.
fn parse_duration(raw: &str) -> Option<Duration> {
    let (mut total, mut digits) = (0u64, String::new());
    for c in raw.chars() {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        let unit = match c {
            'd' => 86400,
            'h' => 3600,
            'm' => 60,
            's' => 1,
            _ => return None,
        };
        total = total.checked_add(digits.parse::<u64>().ok()?.checked_mul(unit)?)?;
        digits.clear();
    }
    (digits.is_empty() && total > 0).then(|| Duration::from_secs(total))
}

/// Returns JWT_SECRET, creating and writing down whatever is missing. Both
/// servers use one file, so a token from either is good at both.
fn ensure_secrets(dir: &Path) -> io::Result<String> {
    fs::create_dir_all(dir)?;
    let path = dir.join(SECRETS_FILE);
    let mut stored = BTreeMap::new();
    match fs::read_to_string(&path) {
        Ok(text) => {
            for line in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
                if let Some((k, v)) = line.split_once('=') {
                    stored.insert(k.trim().to_owned(), v.trim().trim_matches('"').to_owned());
                }
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let mut changed = false;
    for key in SECRET_KEYS {
        if var(key).is_none() && stored.get(key).is_none_or(String::is_empty) {
            let mut raw = [0u8; 48];
            rand::rng().fill_bytes(&mut raw);
            stored.insert(key.to_owned(), URL_SAFE_NO_PAD.encode(raw));
            changed = true;
        }
    }
    if changed {
        let mut text = String::from(
            "# Generated by Local Drive. Keep this file private.\n# These were created automatically on first start. Changing one\n# signs everyone out; deleting the file regenerates them.\n\n",
        );
        for key in SECRET_KEYS {
            if let Some(v) = stored.get(key) {
                text.push_str(&format!("{key}={v}\n"));
            }
        }
        write_private(&path, &text)?;
    }
    Ok(var("JWT_SECRET").or_else(|| stored.remove("JWT_SECRET")).unwrap_or_default())
}

fn write_private(path: &Path, text: &str) -> io::Result<()> {
    use io::Write;
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    o.open(path)?.write_all(text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations_match_the_go_forms() {
        assert_eq!(parse_duration("30d"), Some(Duration::from_secs(30 * 86400)));
        assert_eq!(parse_duration("1h30m"), Some(Duration::from_secs(5400)));
        for bad in ["", "15", "m", "0s", "5x", "99999999999999999999d"] {
            assert_eq!(parse_duration(bad), None, "{bad}");
        }
    }

    #[test]
    fn addresses_match_the_go_forms() {
        for ok in ["9683", ":9683", "0.0.0.0:9683"] {
            assert_eq!(parse_address(ok), Some(([0, 0, 0, 0], 9683).into()), "{ok}");
        }
        assert_eq!(parse_address("localhost:1"), Some(([127, 0, 0, 1], 1).into()));
        assert_eq!(parse_address("nowhere"), None);
    }

    #[test]
    fn secrets_are_written_once_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let first = ensure_secrets(dir.path()).unwrap();
        assert!(first.len() >= 32);
        assert_eq!(ensure_secrets(dir.path()).unwrap(), first);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(dir.path().join(SECRETS_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }
}
