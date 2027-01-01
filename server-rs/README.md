# KiDrive server in Rust

A rewrite of [`server/`](../server) that lands one route at a time.

This server stands in front of the Go one. It answers the routes that have been
rewritten and passes the rest, websockets included, to the Go server behind it.
Both share one SQLite database, one schema and one signing secret, so nothing is
missing while the work goes on and either server can be run alone at any point.

```
browser, apps ──▶ Rust :9683 and :5437 ──▶ Go, on a loopback port
                        └──── one database ────┘
```

## Run

```
cd web-client && pnpm install && pnpm build   # the web interface, built in
cd ../server  && go build -o ../go-kidrive ./cmd/localdrive
cd ../server-rs && LEGACY_BIN=../go-kidrive cargo run --release
```

The web interface is included when `web-client/out` exists at build time.
`go build` needs something in `server/internal/webui/dist`, as it always has.

Every variable in `server/.env.example` means the same here. Three are new:

| Variable | Meaning |
| --- | --- |
| `LEGACY_BIN` | The Go binary. It is started, and stopped, by this server. |
| `LEGACY_URL` | A Go server that is already running, such as `http://127.0.0.1:9000`. |
| `WEB_DIR` | Serve the web interface from a directory instead of the binary. |

With neither `LEGACY_` variable, a route that is not rewritten answers 501 with
code `not_ported`. `LD_DOMAIN` is refused: this server cannot issue certificates
yet.

## What has moved

| Area | State |
| --- | --- |
| Status, invites, token refresh, sign out | Rust |
| Profile, two factor, people, sessions, activity | Rust |
| Photo search: index, names, model | Rust |
| Web interface | served by Rust, still written in Next.js |
| Sign in, register, passwords | Go: also updates the Samba account |
| Approving and revoking devices, changing settings | Go: also sends live events |
| Files, uploads, thumbnails, sharing | Go |
| Drives, pools, datasets, network shares | Go |
| Setup, service install, updates, certificates | Go |
| Flutter apps | unchanged |

## Checks

```
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
python3 tests/parity.py ../go-kidrive target/debug/kidrive
```

`parity.py` sends the same requests to the Go server alone and to this one, and
fails on any difference. **A route has moved when its requests are in there.**

## Why it is built this way

Compared before starting:

- [RustyFile](https://github.com/zaakirio/RustyFile) and
  [FileHub](https://github.com/Llesue/filehub): one binary, SQLite compiled in,
  the web interface embedded. Same shape here, with axum and rusqlite.
- [ferry](https://github.com/kakra/ferry) and
  [fileloft](https://github.com/sound-systems/fileloft): tus uploads in Rust.
  The candidates to study when uploads move.
- [Dioxus](https://github.com/DioxusLabs/dioxus) and
  [Leptos](https://github.com/leptos-rs/leptos): for the interface. Dioxus also
  targets Android and desktop, which is what the Flutter app covers today.

No code was taken from any of them.
