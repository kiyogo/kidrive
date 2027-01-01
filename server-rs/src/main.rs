use std::{net::SocketAddr, process::ExitCode, time::Duration};

use kidrive::{
    app::App,
    config::{Config, Legacy},
    db::Db,
    legacy, photos,
};

#[tokio::main]
async fn main() -> ExitCode {
    let level = std::env::var("LOG_LEVEL").unwrap_or_else(|_| "info".into());
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(format!("{level},hyper=warn")))
        .with_writer(std::io::stderr)
        .init();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let cfg = Config::load()?;
    tracing::info!(database = %cfg.db_path.display(), legacy = ?cfg.legacy, "starting kidrive");

    let (mut child, url) = match &cfg.legacy {
        Legacy::None => (None, None),
        Legacy::Url(u) => (None, Some(u.clone())),
        Legacy::Binary(b) => {
            let (c, u) = legacy::spawn(b)?;
            (Some(c), Some(u))
        }
    };
    // the Go server goes first: it owns the rest of start-up, and two processes
    // creating one database is a race not worth having
    let mut version = env!("CARGO_PKG_VERSION").to_owned();
    let proxy = url.map(legacy::Proxy::new);
    if let Some(p) = &proxy {
        if !p.ready(Duration::from_secs(60)).await {
            return Err("the Go server did not start within a minute".into());
        }
        if let Some(v) = p.get_json("/healthz", None).await.and_then(|h| h["version"].as_str().map(str::to_owned)) {
            version = v;
        }
    }
    let path = cfg.db_path.clone();
    let db = tokio::task::spawn_blocking(move || Db::open(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("open the database: {e:?}"))?;

    let router = App::new(&cfg, db, proxy, version, photos::MODEL_SOURCE).router();
    let mut servers = tokio::task::JoinSet::new();
    let (stop, stopped) = tokio::sync::watch::channel(false);
    for addr in &cfg.listen {
        let listener = tokio::net::TcpListener::bind(addr).await.map_err(|e| format!("could not listen on {addr}: {e}"))?;
        tracing::info!(%addr, "listening");
        let mut stopped = stopped.clone();
        servers.spawn(
            axum::serve(listener, router.clone().into_make_service_with_connect_info::<SocketAddr>())
                .with_graceful_shutdown(async move {
                    let _ = stopped.changed().await;
                })
                .into_future(),
        );
    }

    let outcome = tokio::select! {
        () = asked_to_stop() => Ok(()),
        r = exited(&mut child) => Err(format!("the Go server stopped on its own: {r}")),
    };
    tracing::info!("shutting down");
    let _ = stop.send(true);
    // a websocket stays open for as long as its page does, so this cannot wait
    // for every connection to finish
    let _ = tokio::time::timeout(Duration::from_secs(5), async { while servers.join_next().await.is_some() {} }).await;
    if let Some(c) = &mut child {
        stop_child(c).await;
    }
    outcome
}

async fn exited(child: &mut Option<tokio::process::Child>) -> String {
    match child {
        Some(c) => c.wait().await.map_or_else(|e| e.to_string(), |s| s.to_string()),
        None => std::future::pending().await,
    }
}

async fn stop_child(c: &mut tokio::process::Child) {
    // ask first, so it can finish writing and fold its log into the database
    #[cfg(unix)]
    if let Some(pid) = c.id() {
        // SAFETY: kill only sends a signal, to a child we have not yet reaped
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        if tokio::time::timeout(Duration::from_secs(10), c.wait()).await.is_ok() {
            return;
        }
    }
    let _ = c.kill().await;
}

async fn asked_to_stop() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else {
            return std::future::pending().await;
        };
        tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}
