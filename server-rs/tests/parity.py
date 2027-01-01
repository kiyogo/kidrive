#!/usr/bin/env python3
"""Sends the same requests to the Go server and to the Rust one, and fails on
any difference in status or body. Needs only Python.

    python3 tests/parity.py <go binary> <rust binary>
"""
import base64, hashlib, hmac, http.client, json, os, re, shutil, socket, struct, subprocess, sys, tempfile, time

GO, RUST = map(os.path.abspath, sys.argv[1:3])
VOLATILE = re.compile(r"(_at|_sec|token|secret|url|code|codes|link|payload|cursor|seed)$|^(id|server_id|session_id|user_id|invite_id|session|used_by|target_user|account|ip)$")


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Server:
    def __init__(self, binary, **env):
        self.dir, self.port = tempfile.mkdtemp(), port()
        clean = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "TMPDIR", "SYSTEMROOT")}
        at = f"127.0.0.1:{self.port}"
        self.log = open(os.path.join(self.dir, "log"), "w")
        self.proc = subprocess.Popen([binary, "serve"], env={**clean, "DATA_DIR": self.dir, "LISTEN_ADDR": at, "WEB_LISTEN_ADDR": at, "LOG_LEVEL": "warn",
                                     "ENABLE_LAN_DISCOVERY_DEFAULT": "false", "ACCESS_TOKEN_TTL": "1h", **env}, stdout=self.log, stderr=self.log)
        for _ in range(200):
            try:
                if self.call("GET", "/healthz")[0] == 200:
                    return
            except OSError:
                pass
            time.sleep(0.1)
        sys.exit(f"{binary} did not start:\n" + open(self.log.name).read())

    def call(self, method, path, body=None, token=None, raw=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        h = dict(headers or {})
        if token:
            h["Authorization"] = "Bearer " + token
        data = raw if raw is not None else None if body is None else json.dumps(body).encode()
        c.request(method, path, data, h)
        r = c.getresponse()
        text = r.read()
        try:
            return r.status, json.loads(text), r.headers
        except ValueError:
            return r.status, text, r.headers

    def stop(self):
        self.proc.terminate()
        self.proc.wait(20)
        shutil.rmtree(self.dir, ignore_errors=True)


def mask(v, key=""):
    """Hides what must differ between two servers, but not whether it is there."""
    if isinstance(v, dict):
        return {k: mask(x, k) for k, x in v.items()}
    if isinstance(v, list) and key == "activity":
        # two entries written in the same millisecond come back in either order
        times = [x["created_at"] for x in v]
        assert times == sorted(times, reverse=True), "activity is not newest first"
        return sorted((mask(x) for x in v), key=lambda x: json.dumps(x, sort_keys=True))
    if isinstance(v, list):
        return [f"<{key}>" for _ in v] if VOLATILE.search(key) else [mask(x, key) for x in v]
    return f"<{type(v).__name__}:{bool(v)}>" if VOLATILE.search(key) and not isinstance(v, bool) else v


def totp(secret, skew=0):
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    h = hmac.new(key, struct.pack(">Q", int(time.time()) // 30 + skew), hashlib.sha1).digest()
    at = h[19] & 15
    return f"{(struct.unpack('>I', h[at:at + 4])[0] & 0x7fffffff) % 10**6:06}"


def scenario(s):
    """Every request a person's devices make to a ported route, and the Go ones
    around them that the ported ones have to agree with."""
    out, st = [], {}

    def do(name, method, path, body=None, who=None, **kw):
        code, data, _ = s.call(method, "/api/v1" + path, body, st.get(who), **kw)
        out.append((name, code, mask(data) if isinstance(data, (dict, list)) else data.decode(errors="replace")))
        return data

    do("status before setup", "GET", "/status")
    a = do("setup", "POST", "/setup", {"username": "owner", "password": "mật khẩu dài", "server_name": "Nhà tôi", "device_name": "Laptop", "platform": "web"})
    st["a"] = a["access_token"]
    do("status after setup", "GET", "/status")

    for name, token in [("no", None), ("bad", "x.y.z"), ("unsigned", "eyJhbGciOiJub25lIn0." + a["access_token"].split(".")[1] + ".")]:
        st["t"] = token
        do(f"{name} token", "GET", "/sessions", who="t")
    do("profile", "PATCH", "/me/profile", {"display_name": "  Chủ nhà "}, "a")
    do("blank profile", "PATCH", "/me/profile", {"display_name": " "}, "a")
    do("unknown field", "PATCH", "/me/profile", {"nickname": "x"}, "a")
    do("broken json", "PATCH", "/me/profile", who="a", raw=b"{")
    do("oversized json", "PATCH", "/me/profile", who="a", raw=b'{"display_name":"' + b"x" * (1 << 20) + b'"}')
    do("me", "GET", "/me", who="a")

    inv = do("invite", "POST", "/admin/invites", {"label": "Mẹ"}, "a")
    do("long invite label", "POST", "/admin/invites", {"label": "x" * 65}, "a")
    do("check invite", "GET", f"/invites/{inv['code'].lower()}/check")
    do("check wrong invite", "GET", "/invites/NOPE/check")
    m = do("register", "POST", "/auth/register", {"username": "guest", "password": "another-long-one", "invite_code": inv["code"], "email": "G@x.vn"})
    st["m"] = m["access_token"]
    do("used invite", "GET", f"/invites/{inv['code']}/check")
    old = do("old invite", "POST", "/admin/invites", {"expires_at": 1000}, "a")
    do("expired invite", "GET", f"/invites/{old['code']}/check")
    do("revoke invite", "DELETE", f"/admin/invites/{old['id']}", who="a")
    do("revoke twice", "DELETE", f"/admin/invites/{old['id']}", who="a")
    do("invites", "GET", "/admin/invites", who="a")
    for path in ["/admin/invites", "/admin/devices/pending"]:
        do(f"member at {path}", "GET", path, who="m")

    for path in ["/users", "/users?q=GUE", "/users?q=%25", "/sessions", "/devices/pending", "/server/settings"]:
        do(f"member {path}", "GET", path, who="m")
    do("admin pending", "GET", "/admin/devices/pending", who="a")
    do("change settings, Go", "PATCH", "/server/settings", {"server_name": "Nhà mới", "trash_retention_days": 7}, "a")
    do("read settings", "GET", "/server/settings", who="a")
    do("status after rename", "GET", "/status")

    r = do("refresh", "POST", "/auth/refresh", {"refresh_token": a["refresh_token"]})
    do("replayed refresh", "POST", "/auth/refresh", {"refresh_token": a["refresh_token"]})
    do("empty refresh", "POST", "/auth/refresh", {})
    st["a"] = r["access_token"]
    do("refreshed token", "GET", "/me", who="a")
    do("session status", "GET", f"/auth/session/{r['session_id']}/status", who="a")
    do("somebody else's session", "GET", f"/auth/session/{r['session_id']}/status", who="m")
    do("no such session", "GET", "/auth/session/none/status", who="a")

    do("verify before begin", "POST", "/auth/2fa/verify", {"code": "123456"}, "m")
    t = do("begin 2fa", "POST", "/auth/2fa/begin", who="m")
    do("wrong code", "POST", "/auth/2fa/verify", {"code": "000000x"}, "m")
    do("right code", "POST", "/auth/2fa/verify", {"code": f" {totp(t['secret'])} "}, "m")
    do("begin again", "POST", "/auth/2fa/begin", who="m")
    who = {"username": "guest", "password": "another-long-one"}
    do("login without code", "POST", "/auth/login", who)
    do("login with code", "POST", "/auth/login", {**who, "totp_code": totp(t["secret"])})
    do("login with recovery code", "POST", "/auth/login", {**who, "totp_code": t["recovery_codes"][0].lower()})
    do("recovery code again", "POST", "/auth/login", {**who, "totp_code": t["recovery_codes"][0]})
    do("disable with wrong password", "POST", "/auth/2fa/disable", {"password": "nope"}, "m")
    do("disable", "POST", "/auth/2fa/disable", {"password": "another-long-one"}, "m")
    do("login after disable", "POST", "/auth/login", who)

    row = {"node_id": "dataset:tank/Ảnh/a b.jpg", "data": {"v": "1", "faces": [{"g": 1}], "n": 1.50}}
    do("save photo", "PUT", "/photo-index", {"items": [row, {"node_id": "z", "data": {}}]}, "m")
    do("list photos", "GET", "/photo-index?limit=1", who="m")
    do("next page", "GET", "/photo-index?limit=1&after=dataset:tank/%E1%BA%A2nh/a%20b.jpg", who="m")
    do("other account", "GET", "/photo-index", who="a")
    for name, bad in [("text", "x"), ("null", None), ("list", [])]:
        do(f"{name} as photo data", "PUT", "/photo-index", {"items": [{"node_id": "x", "data": bad}]}, "m")
    do("no node id", "PUT", "/photo-index", {"items": [{"node_id": "", "data": {}}]}, "m")
    do("too many", "PUT", "/photo-index", {"items": [{"node_id": str(i), "data": {}} for i in range(101)]}, "m")
    do("empty state", "GET", "/photo-state", who="m")
    do("save state", "PUT", "/photo-state", {"faces": True, "people": {"1": "Mai"}, "houses": {"2": "Nhà"}}, "m")
    do("bad state", "PUT", "/photo-state", [], "m")
    do("forget faces", "DELETE", "/photo-index/faces", who="m")
    do("photos after", "GET", "/photo-index", who="m")
    do("state after", "GET", "/photo-state", who="m")
    do("remove photo", "PUT", "/photo-index", {"remove": ["z"]}, "m")
    do("model status", "GET", "/photo-model", who="m")
    do("member downloads model", "POST", "/photo-model", who="m")
    for name in ["clip-text.onnx", "..%2Flocaldrive.sqlite", "other"]:
        do(f"model {name}", "GET", f"/photo-model/{name}", who="m")

    do("must change", "POST", f"/admin/users/{m['user']['id']}/reset-password", {"new_password": "temporary-1"}, "a")
    st["m"] = do("login on temporary", "POST", "/auth/login", {"username": "guest", "password": "temporary-1"})["access_token"]
    do("read on temporary", "GET", "/sessions", who="m")
    do("write on temporary", "PATCH", "/me/profile", {"display_name": "x"}, "m")
    do("member activity", "GET", "/activity?limit=3", who="m")
    for q in ["", "?limit=2", "?limit=0", "?limit=x&action=auth.login", "?node_id=none", "?all=1&limit=200"]:
        do(f"activity {q}", "GET", "/activity" + q, who="a")
    do("logout", "POST", "/auth/logout", who="m")
    do("after logout", "GET", "/sessions", who="m")
    do("no such endpoint", "GET", "/nothing", who="a")
    do("wrong method", "DELETE", "/status")
    do("files, Go", "GET", "/nodes?parent_id=root", who="a")
    do("options", "OPTIONS", "/nodes", headers={"Origin": "http://x.vn"})
    return out, st


def websocket(s, token):
    with socket.create_connection(("127.0.0.1", s.port), 10) as c:
        c.sendall(f"GET /api/v1/ws?access_token={token} HTTP/1.1\r\nHost: 127.0.0.1:{s.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
                  f"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n".encode())
        got = c.recv(4096)
        if b" 101 " not in got.split(b"\r\n")[0] or b"s3pplmbitxaq9kygzzhzrbk+xoo=" not in got.lower():
            return False
        # a ping has to come back through both servers
        c.sendall(b"\x89\x80\x00\x00\x00\x00")
        end = time.time() + 5
        tail = got.split(b"\r\n\r\n", 1)[1]
        while b"\x8a\x00" not in tail and time.time() < end:
            tail += c.recv(4096)
        return b"\x8a\x00" in tail


def main():
    go, rust = Server(GO), Server(RUST, LEGACY_BIN=GO)
    try:
        (want, _), (got, st) = scenario(go), scenario(rust)
        bad = 0
        for w, g in zip(want, got, strict=True):
            if w != g:
                bad += 1
                print(f"DIFFERENT {w[0]}\n  go:   {w[1]} {json.dumps(w[2], ensure_ascii=False)}\n  rust: {g[1]} {json.dumps(g[2], ensure_ascii=False)}")
        for name, s in (("go", go), ("rust", rust)):
            if not websocket(s, st["a"] if s is rust else scenario_token(s)):
                bad += 1
                print(f"websocket through {name} failed")
        h = rust.call("GET", "/api/v1/nodes", headers={"Origin": "http://x.vn"})[2]
        for k in ("Access-Control-Allow-Origin", "X-Content-Type-Options", "X-Request-Id"):
            if len(h.get_all(k) or []) != 1:
                bad += 1
                print(f"{k} sent {len(h.get_all(k) or [])} times on a forwarded response")
        print(f"{len(want)} requests, {bad} differences")
        return bad != 0
    finally:
        go.stop(), rust.stop()


def scenario_token(s):
    return s.call("POST", "/api/v1/auth/login", {"username": "owner", "password": "mật khẩu dài"})[1]["access_token"]


if __name__ == "__main__":
    sys.exit(main())
