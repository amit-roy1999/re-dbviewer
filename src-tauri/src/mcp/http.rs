//! Streamable HTTP transport (POST /mcp only) on 127.0.0.1, one JSON body per reply.
//! Checks, in order: Host/Origin (403) -> method/path (404/405) -> Content-Type (415) ->
//! bearer auth (401) -> chunked (400) / Content-Length (411) / size (413) -> handler.
//!
//! Public items: `Verifier`, `Handler`, `HttpHandle` (`port()`, `stop()`), `start(port, verify, handler)`
//! (port 0 = ephemeral, for tests), `ct_eq`, `verify_against_hash(hash_hex, presented)`,
//! limits `MAX_HEADER_BYTES`, `MAX_HEADERS`, `MAX_BODY_BYTES`, `MAX_CONNECTIONS`.

use super::protocol::{HttpMeta, Reply};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

pub const MAX_HEADER_BYTES: usize = 8 * 1024;
pub const MAX_HEADERS: usize = 32;
pub const MAX_BODY_BYTES: usize = 128 * 1024;
pub const MAX_CONNECTIONS: usize = 8;
const IO_TIMEOUT: Duration = Duration::from_secs(10);

/// Decides whether a presented bearer token is valid (caller owns the comparison; see `verify_against_hash`).
pub type Verifier = Arc<dyn Fn(&str) -> bool + Send + Sync>;
pub type Handler = Arc<dyn Fn(&[u8], &HttpMeta) -> Reply + Send + Sync>;

/// Constant-time equality (length is not secret here: callers compare fixed-size digests).
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// True when sha256(presented), hex, equals `hash_hex`, compared in constant time.
pub fn verify_against_hash(hash_hex: &str, presented: &str) -> bool {
    let d = Sha256::digest(presented.as_bytes());
    let hex: String = d.iter().map(|b| format!("{b:02x}")).collect();
    ct_eq(hex.as_bytes(), hash_hex.to_ascii_lowercase().as_bytes())
}

#[derive(Debug)]
pub struct HttpHandle {
    port: u16,
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl HttpHandle {
    #[cfg(test)]
    pub fn port(&self) -> u16 {
        self.port
    }
    /// Stops accepting and joins the accept thread. Idempotent. In-flight requests finish on their own.
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(j) = self.join.take() {
            let _ = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, self.port)), Duration::from_secs(1));
            let _ = j.join();
        }
    }
}

impl Drop for HttpHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

struct ConnGuard(Arc<AtomicUsize>);
impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn start(port: u16, verify: Verifier, handler: Handler) -> Result<HttpHandle, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse { format!("port {port} is already in use") } else { format!("could not listen on port {port}: {e}") }
    })?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let stop = Arc::new(AtomicBool::new(false));
    let active = Arc::new(AtomicUsize::new(0));
    let stop2 = stop.clone();
    let join = std::thread::Builder::new()
        .name("mcp-http".into())
        .spawn(move || {
            for conn in listener.incoming() {
                if stop2.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut s) = conn else { continue };
                if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                    active.fetch_sub(1, Ordering::SeqCst);
                    let _ = s.set_write_timeout(Some(Duration::from_secs(1)));
                    let _ = std::thread::Builder::new().name("mcp-busy".into()).spawn(move || {
                        respond(&mut s, 503, &[], &rpc_err(-32000, "too many connections"));
                        finish(s);
                    });
                    continue;
                }
                let (guard, v, h) = (ConnGuard(active.clone()), verify.clone(), handler.clone());
                let _ = std::thread::Builder::new().name("mcp-conn".into()).spawn(move || {
                    let _g = guard;
                    serve(s, port, &v, &h);
                });
                // spawn failure drops the closure, and with it the guard
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(HttpHandle { port, stop, join: Some(join) })
}

fn rpc_err(code: i64, msg: &str) -> Vec<u8> {
    serde_json::json!({ "jsonrpc": "2.0", "error": { "code": code, "message": msg } }).to_string().into_bytes()
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK", 202 => "Accepted", 400 => "Bad Request", 401 => "Unauthorized", 403 => "Forbidden",
        404 => "Not Found", 405 => "Method Not Allowed", 411 => "Length Required", 413 => "Payload Too Large",
        415 => "Unsupported Media Type", 431 => "Request Header Fields Too Large", 503 => "Service Unavailable",
        _ => "Error",
    }
}

fn respond(s: &mut TcpStream, status: u16, extra: &[(&str, &str)], body: &[u8]) {
    let mut h = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n",
        reason(status), body.len()
    );
    for (k, v) in extra {
        h.push_str(&format!("{k}: {v}\r\n"));
    }
    h.push_str("\r\n");
    let _ = s.write_all(h.as_bytes()).and_then(|_| s.write_all(body)).and_then(|_| s.flush());
}

fn hdr<'a>(headers: &'a [httparse::Header<'a>], name: &str) -> Option<&'a str> {
    headers.iter().find(|h| h.name.eq_ignore_ascii_case(name)).and_then(|h| std::str::from_utf8(h.value).ok()).map(str::trim)
}

/// Close politely: send FIN, then discard unread request bytes (bounded) so closing with
/// data in the receive buffer cannot turn into an RST that destroys the client's unread response.
fn finish(mut s: TcpStream) {
    let _ = s.flush();
    let _ = s.shutdown(std::net::Shutdown::Write);
    let deadline = std::time::Instant::now() + Duration::from_millis(200);
    let (mut left, mut tmp) = (MAX_BODY_BYTES + MAX_HEADER_BYTES, [0u8; 8192]);
    while left > 0 {
        let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()).filter(|d| !d.is_zero()) else { break };
        let _ = s.set_read_timeout(Some(rem));
        match s.read(&mut tmp) {
            Ok(0) | Err(_) => break,
            Ok(n) => left = left.saturating_sub(n),
        }
    }
}

fn serve(mut s: TcpStream, port: u16, verify: &Verifier, handler: &Handler) {
    serve_inner(&mut s, port, verify, handler);
    finish(s);
}

fn serve_inner(s: &mut TcpStream, port: u16, verify: &Verifier, handler: &Handler) {
    let _ = s.set_read_timeout(Some(IO_TIMEOUT));
    let _ = s.set_write_timeout(Some(IO_TIMEOUT));
    let _ = s.set_nodelay(true);

    // Read the head (up to the blank line), bounded.
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let mut tmp = [0u8; 2048];
    let end = loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return respond(s, 431, &[], &rpc_err(-32600, "headers too large"));
        }
        match s.read(&mut tmp) {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    };
    if end > MAX_HEADER_BYTES {
        return respond(s, 431, &[], &rpc_err(-32600, "headers too large"));
    }
    let mut hs = [httparse::EMPTY_HEADER; MAX_HEADERS];
    let mut req = httparse::Request::new(&mut hs);
    match req.parse(&buf[..end]) {
        Ok(httparse::Status::Complete(_)) => {}
        Err(httparse::Error::TooManyHeaders) => return respond(s, 431, &[], &rpc_err(-32600, "too many headers")),
        _ => return respond(s, 400, &[], &rpc_err(-32600, "malformed request")),
    }
    let (method, path) = (req.method.unwrap_or(""), req.path.unwrap_or(""));
    let h = &*req.headers;

    // 1. Host / Origin (DNS rebinding).
    let host_ok = hdr(h, "host").is_some_and(|v| {
        let v = v.to_ascii_lowercase();
        v == format!("127.0.0.1:{port}") || v == format!("localhost:{port}")
    });
    let origin_ok = hdr(h, "origin").is_none_or(|v| {
        let v = v.to_ascii_lowercase();
        v == format!("http://127.0.0.1:{port}") || v == format!("http://localhost:{port}")
    });
    if !host_ok || !origin_ok {
        return respond(s, 403, &[], &rpc_err(-32600, "forbidden host or origin"));
    }
    // 2. Method / path.
    if path != "/mcp" {
        return respond(s, 404, &[], &rpc_err(-32600, "not found"));
    }
    if method != "POST" {
        return respond(s, 405, &[("Allow", "POST")], &rpc_err(-32600, "method not allowed"));
    }
    // 3. Content-Type.
    let ct_ok = hdr(h, "content-type").is_some_and(|v| v.split(';').next().is_some_and(|m| m.trim().eq_ignore_ascii_case("application/json")));
    if !ct_ok {
        return respond(s, 415, &[], &rpc_err(-32600, "Content-Type must be application/json"));
    }
    // 4. Auth.
    let token = hdr(h, "authorization").and_then(|a| {
        let (scheme, t) = a.split_once(' ')?;
        scheme.eq_ignore_ascii_case("bearer").then(|| t.trim())
    });
    if !token.is_some_and(|t| verify(t)) {
        return respond(s, 401, &[("WWW-Authenticate", "Bearer realm=\"re-dbviewer\"")], &rpc_err(-32001, "unauthorized"));
    }
    // 5. Body framing.
    if hdr(h, "transfer-encoding").is_some() {
        return respond(s, 400, &[], &rpc_err(-32600, "chunked requests are not supported"));
    }
    let Some(len) = hdr(h, "content-length") else {
        return respond(s, 411, &[], &rpc_err(-32600, "Content-Length required"));
    };
    let Ok(len) = len.parse::<usize>() else {
        return respond(s, 400, &[], &rpc_err(-32600, "bad Content-Length"));
    };
    if len > MAX_BODY_BYTES {
        return respond(s, 413, &[], &rpc_err(-32600, "body too large"));
    }
    let meta = HttpMeta {
        protocol_version: hdr(h, "mcp-protocol-version").map(Into::into),
        mcp_method: hdr(h, "mcp-method").map(Into::into),
        mcp_name: hdr(h, "mcp-name").map(Into::into),
        user_agent: hdr(h, "user-agent").map(Into::into),
    };
    let mut body = buf[end..].to_vec();
    body.truncate(len);
    if body.len() < len {
        let mut rest = vec![0u8; len - body.len()];
        if s.read_exact(&mut rest).is_err() {
            return;
        }
        body.extend_from_slice(&rest);
    }
    match handler(&body, &meta) {
        Reply::Accepted => respond(s, 202, &[], b""),
        Reply::Json { status, body } => respond(s, status, &[], body.to_string().as_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const TOKEN: &str = "redbv_testtoken";

    fn server() -> HttpHandle {
        let hash: String = Sha256::digest(TOKEN.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        let verify: Verifier = Arc::new(move |t| verify_against_hash(&hash, t));
        let defs = json!([{ "name": "echo" }]);
        let handler: Handler = Arc::new(move |b, m| {
            super::super::protocol::handle(b, m, &defs, &|_, a, _| Ok(a.clone()))
        });
        start(0, verify, handler).unwrap()
    }

    /// Sends raw bytes, returns (status, lowercase head, body).
    fn raw(port: u16, req: &str) -> (u16, String, String) {
        let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut out = Vec::new();
        let _ = s.read_to_end(&mut out);
        let text = String::from_utf8_lossy(&out).to_string();
        let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let status = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        (status, head.to_ascii_lowercase(), body.to_string())
    }

    fn post(port: u16, extra: &str, body: &str) -> (u16, String, String) {
        raw(port, &format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nAuthorization: Bearer {TOKEN}\r\n{extra}Content-Length: {}\r\n\r\n{body}",
            body.len()
        ))
    }

    #[test]
    fn happy_path_and_initialize() {
        let srv = server();
        let p = srv.port();
        let (st, head, body) = post(p, "", r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#);
        assert_eq!(st, 200);
        assert!(head.contains("cache-control: no-store") && head.contains("connection: close"));
        assert!(!head.contains("access-control"));
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["result"]["serverInfo"]["name"], "re-dbviewer");
        let (st, _, body) = post(p, "", r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
        assert_eq!((st, body.as_str()), (202, ""));
        let (st, _, body) = post(p, "", r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"echo","arguments":{"a":1}}}"#);
        assert_eq!(st, 200);
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["result"]["structuredContent"], json!({"a":1}));
    }

    #[test]
    fn auth_host_origin() {
        let srv = server();
        let p = srv.port();
        let b = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        let mk = |host: &str, extra: &str, auth: &str| format!(
            "POST /mcp HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\n{auth}{extra}Content-Length: {}\r\n\r\n{b}", b.len());
        let good = format!("Authorization: Bearer {TOKEN}\r\n");
        assert_eq!(raw(p, &mk(&format!("localhost:{p}"), "", &good)).0, 200);
        assert_eq!(raw(p, &mk("evil.example", "", &good)).0, 403);
        assert_eq!(raw(p, &mk(&format!("127.0.0.1:{}", p.wrapping_add(1)), "", &good)).0, 403);
        assert_eq!(raw(p, &mk(&format!("127.0.0.1:{p}"), "Origin: http://evil.example\r\n", &good)).0, 403);
        assert_eq!(raw(p, &mk(&format!("127.0.0.1:{p}"), &format!("Origin: http://localhost:{p}\r\n"), &good)).0, 200);
        let (st, head, body) = raw(p, &mk(&format!("127.0.0.1:{p}"), "", ""));
        assert_eq!(st, 401);
        assert!(head.contains("www-authenticate: bearer realm=\"re-dbviewer\""));
        assert!(serde_json::from_str::<Value>(&body).unwrap().get("id").is_none());
        assert_eq!(raw(p, &mk(&format!("127.0.0.1:{p}"), "", "Authorization: Bearer nope\r\n")).0, 401);
        assert_eq!(raw(p, &mk(&format!("127.0.0.1:{p}"), "", "Authorization: Basic abc\r\n")).0, 401);
    }

    #[test]
    fn method_path_type_and_framing() {
        let srv = server();
        let p = srv.port();
        let base = format!("Host: 127.0.0.1:{p}\r\nAuthorization: Bearer {TOKEN}\r\n");
        for m in ["GET", "DELETE", "OPTIONS"] {
            let (st, head, _) = raw(p, &format!("{m} /mcp HTTP/1.1\r\n{base}\r\n"));
            assert_eq!(st, 405, "{m}");
            assert!(head.contains("allow: post") && !head.contains("access-control"));
        }
        assert_eq!(raw(p, &format!("POST /other HTTP/1.1\r\n{base}Content-Type: application/json\r\nContent-Length: 0\r\n\r\n")).0, 404);
        assert_eq!(raw(p, &format!("POST /mcp HTTP/1.1\r\n{base}Content-Type: text/plain\r\nContent-Length: 2\r\n\r\n{{}}")).0, 415);
        assert_eq!(raw(p, &format!("POST /mcp HTTP/1.1\r\n{base}Content-Type: application/json\r\n\r\n{{}}")).0, 411);
        assert_eq!(raw(p, &format!("POST /mcp HTTP/1.1\r\n{base}Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n")).0, 400);
        assert_eq!(raw(p, &format!("POST /mcp HTTP/1.1\r\n{base}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n", MAX_BODY_BYTES + 1)).0, 413);
        // body at the limit is accepted by framing (handler answers 400 for non-JSON-RPC)
        let big = " ".repeat(MAX_BODY_BYTES);
        assert_eq!(post(p, "", &big).0, 400);
        // oversize headers and header count
        let many: String = (0..40).map(|i| format!("X-{i}: v\r\n")).collect();
        assert_eq!(raw(p, &format!("POST /mcp HTTP/1.1\r\n{base}{many}\r\n")).0, 431);
        let long = "a".repeat(MAX_HEADER_BYTES + 100);
        assert_eq!(raw(p, &format!("POST /mcp HTTP/1.1\r\n{base}X-Long: {long}\r\n\r\n")).0, 431);
    }

    #[test]
    fn meta_headers_reach_handler_and_stop_frees_port() {
        let srv = server();
        let p = srv.port();
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}"#;
        assert_eq!(post(p, "MCP-Protocol-Version: 2026-07-28\r\nMcp-Method: tools/list\r\n", body).0, 200);
        assert_eq!(post(p, "", body).0, 400);
        let mut srv = srv;
        srv.stop();
        srv.stop();
        assert!(TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, p)), Duration::from_millis(500)).is_err());
    }

    #[test]
    fn connection_cap_and_port_in_use() {
        let srv = server();
        let p = srv.port();
        assert!(start(p, Arc::new(|_| true), Arc::new(|_, _| Reply::Accepted)).unwrap_err().contains("already in use"));
        // Fill every slot with idle connections, the next one is refused with 503.
        let idle: Vec<TcpStream> = (0..MAX_CONNECTIONS).map(|_| TcpStream::connect((Ipv4Addr::LOCALHOST, p)).unwrap()).collect();
        std::thread::sleep(Duration::from_millis(300));
        let (st, _, _) = raw(p, "GET /mcp HTTP/1.1\r\n\r\n");
        assert_eq!(st, 503);
        drop(idle);
    }

    #[test]
    fn early_reject_with_large_body_never_resets() {
        let srv = server();
        let p = srv.port();
        let body = "x".repeat(100 * 1024);
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{p}\r\nContent-Type: application/json\r\nAuthorization: Bearer wrong\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let hs: Vec<_> = (0..4).map(|_| {
            let req = req.clone();
            std::thread::spawn(move || {
                for _ in 0..50 {
                    let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, p)).unwrap();
                    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                    s.write_all(req.as_bytes()).unwrap();
                    let mut out = Vec::new();
                    s.read_to_end(&mut out).expect("response must not be reset");
                    assert!(String::from_utf8_lossy(&out).starts_with("HTTP/1.1 401"), "got {:?}", String::from_utf8_lossy(&out));
                }
            })
        }).collect();
        for h in hs { h.join().unwrap(); }
    }

    #[test]
    fn hash_verifier() {
        let h: String = Sha256::digest(b"abc").iter().map(|b| format!("{b:02x}")).collect();
        assert!(verify_against_hash(&h, "abc"));
        assert!(!verify_against_hash(&h, "abd"));
        assert!(!verify_against_hash("", "abc"));
        assert!(ct_eq(b"x", b"x") && !ct_eq(b"x", b"xy"));
    }
}
