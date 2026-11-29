//! stdio relay for stdio-only MCP clients (Claude Desktop). Each stdin line is POSTed to the running
//! app's HTTP server; the reply is printed as one line. If the app is down, `protocol::handle` answers
//! locally and every tool call returns an `isError` "not running" result. No DB code, no secrets
//! beyond the token from `REDBV_MCP_TOKEN`. Only MCP JSON goes to stdout; diagnostics go to stderr.
//!
//! Public items: `NOT_RUNNING`, `MAX_LINE_BYTES`, `Relay` (`new`, `relay_line`),
//! `run_with_defs(defs) -> i32` (T9 passes `tools::definitions()`).

use super::protocol::{self, HttpMeta, Reply};
use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

pub const MAX_LINE_BYTES: usize = 1024 * 1024;
pub const NOT_RUNNING: &str = "re-dbviewer is not running or its MCP server is off — open the app and turn on Tools → MCP server";
const READ_TIMEOUT: Duration = Duration::from_secs(60);

pub struct Relay {
    port: u16,
    token: String,
    /// Version negotiated by a legacy `initialize` reply.
    version: Option<String>,
    client: Option<String>,
}

enum Net {
    Refused,
    Failed(String),
    Resp(u16, Vec<u8>),
}

fn jerr(id: &Value, code: i64, msg: &str) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": msg } }).to_string()
}

impl Relay {
    pub fn new(port: u16, token: String) -> Self {
        Self { port, token, version: None, client: None }
    }

    fn meta(&self, v: &Value) -> HttpMeta {
        let p = &v["params"];
        let version = p["_meta"]["io.modelcontextprotocol/protocolVersion"].as_str().map(String::from).or_else(|| self.version.clone());
        let name = (v["method"] == "tools/call").then(|| p["name"].as_str().map(String::from)).flatten();
        let ua = format!("re-dbviewer-stdio/{} ({})", env!("CARGO_PKG_VERSION"), self.client.as_deref().unwrap_or("unknown"));
        HttpMeta { protocol_version: version, mcp_method: v["method"].as_str().map(String::from), mcp_name: name, user_agent: Some(ua) }
    }

    fn post(&self, body: &str, m: &HttpMeta) -> Net {
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, self.port));
        let mut s = match TcpStream::connect_timeout(&addr, Duration::from_secs(3)) {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => return Net::Refused,
            Err(e) => return Net::Failed(e.to_string()),
        };
        let _ = s.set_read_timeout(Some(READ_TIMEOUT));
        let _ = s.set_write_timeout(Some(Duration::from_secs(10)));
        let mut req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nAuthorization: Bearer {}\r\nUser-Agent: {}\r\nConnection: close\r\nContent-Length: {}\r\n",
            self.port, self.token, m.user_agent.as_deref().unwrap_or(""), body.len()
        );
        if let Some(v) = &m.protocol_version { req.push_str(&format!("MCP-Protocol-Version: {v}\r\n")); }
        if let Some(v) = &m.mcp_method { req.push_str(&format!("Mcp-Method: {v}\r\n")); }
        if let Some(n) = &m.mcp_name {
            use base64::Engine;
            let n = if n.bytes().all(|b| b.is_ascii_graphic()) { n.clone() } else {
                format!("=?base64?{}?=", base64::engine::general_purpose::STANDARD.encode(n))
            };
            req.push_str(&format!("Mcp-Name: {n}\r\n"));
        }
        req.push_str("\r\n");
        if s.write_all(req.as_bytes()).and_then(|_| s.write_all(body.as_bytes())).is_err() {
            return Net::Failed("write failed".into());
        }
        let mut out = Vec::new();
        if s.take(MAX_LINE_BYTES as u64 * 2).read_to_end(&mut out).is_err() && out.is_empty() {
            return Net::Failed("read failed".into());
        }
        let mut hs = [httparse::EMPTY_HEADER; 32];
        let mut r = httparse::Response::new(&mut hs);
        match r.parse(&out) {
            Ok(httparse::Status::Complete(n)) => Net::Resp(r.code.unwrap_or(0), out[n..].to_vec()),
            _ => Net::Failed("bad response".into()),
        }
    }

    /// Handles one stdin line. `None` means print nothing (notification / blank line).
    pub fn relay_line(&mut self, line: &str, defs: &Value) -> Option<String> {
        let line = line.trim();
        if line.is_empty() {
            return None;
        }
        let v: Value = serde_json::from_str(line).unwrap_or(Value::Null);
        let id = v.get("id").cloned();
        if v["method"] == "initialize" {
            self.client = v["params"]["clientInfo"]["name"].as_str().map(|n| n.chars().filter(|c| !c.is_control() && *c != '(' && *c != ')').take(40).collect());
        }
        let meta = self.meta(&v);
        let reply = |msg: &str| id.as_ref().map(|i| jerr(i, -32603, msg));
        match self.post(line, &meta) {
            Net::Resp(202, _) => None,
            Net::Resp(401, _) => id.as_ref().map(|i| jerr(i, -32001, "MCP token rejected — copy a fresh config from re-dbviewer → Tools → MCP server")),
            Net::Resp(_, body) => match serde_json::from_slice::<Value>(&body) {
                Ok(b) => {
                    if v["method"] == "initialize" {
                        self.version = b["result"]["protocolVersion"].as_str().map(String::from);
                    }
                    Some(b.to_string())
                }
                Err(_) => reply("unexpected reply from re-dbviewer"),
            },
            Net::Failed(e) => {
                eprintln!("re-dbviewer mcp-stdio: {e}");
                reply("re-dbviewer did not answer")
            }
            Net::Refused => {
                // App is down: answer protocol calls locally; tool calls report "not running".
                let local = |_: &str, _: &Value, _: &protocol::CallCtx| Err::<Value, String>(NOT_RUNNING.into());
                let out = match protocol::handle(line.as_bytes(), &meta, defs, &local) {
                    Reply::Accepted => None,
                    Reply::Json { body, .. } => Some(body),
                };
                if let Some(b) = &out {
                    if v["method"] == "initialize" {
                        self.version = b["result"]["protocolVersion"].as_str().map(String::from);
                    }
                }
                out.map(|b| b.to_string())
            }
        }
    }
}

pub fn run_with_defs(defs: Value) -> i32 {
    let Ok(token) = std::env::var("REDBV_MCP_TOKEN").map(|t| t.trim().to_string()) else {
        eprintln!("re-dbviewer mcp-stdio: REDBV_MCP_TOKEN is required");
        return 2;
    };
    if token.is_empty() || token.bytes().any(|b| !b.is_ascii_graphic()) {
        eprintln!("re-dbviewer mcp-stdio: REDBV_MCP_TOKEN is empty or invalid");
        return 2;
    }
    let port = std::env::var("REDBV_MCP_PORT").ok().and_then(|p| p.trim().parse().ok()).unwrap_or(47821);
    let mut relay = Relay::new(port, token);
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let stdout = std::io::stdout();
    loop {
        let mut buf = Vec::new();
        match (&mut input).take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', &mut buf) {
            Ok(0) => return 0,
            Ok(_) => {}
            Err(_) => return 1,
        }
        let out = if buf.len() > MAX_LINE_BYTES {
            // Drop the rest of the oversized line.
            let mut sink = Vec::new();
            while !buf.ends_with(b"\n") {
                sink.clear();
                match (&mut input).take(64 * 1024).read_until(b'\n', &mut sink) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                if sink.ends_with(b"\n") { break; }
            }
            Some(jerr(&Value::Null, -32600, "message too large"))
        } else {
            relay.relay_line(&String::from_utf8_lossy(&buf), &defs)
        };
        if let Some(o) = out {
            let mut w = stdout.lock();
            if writeln!(w, "{o}").and_then(|_| w.flush()).is_err() {
                return 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::http::{self, Handler, Verifier};
    use super::*;
    use std::sync::{Arc, Mutex};

    fn defs() -> Value {
        json!([{ "name": "echo" }])
    }

    #[test]
    fn app_down_answers_locally() {
        let port = {
            let l = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            l.local_addr().unwrap().port()
        };
        let mut r = Relay::new(port, "t".into());
        let out = r.relay_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"Claude Desktop"}}}"#, &defs()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&out).unwrap()["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(r.relay_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, &defs()), None);
        assert_eq!(r.relay_line("  ", &defs()), None);
        let out = r.relay_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#, &defs()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&out).unwrap()["result"]["tools"], defs());
        let out = r.relay_line(r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo"}}"#, &defs()).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["result"]["isError"], true);
        assert_eq!(v["result"]["content"][0]["text"], NOT_RUNNING);
        // modern style while down
        let out = r.relay_line(r#"{"jsonrpc":"2.0","id":4,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}"#, &defs()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&out).unwrap()["result"]["resultType"], "complete");
    }

    #[test]
    fn relays_to_running_server() {
        let seen: Arc<Mutex<Vec<HttpMeta>>> = Arc::default();
        let seen2 = seen.clone();
        let hash: String = {
            use sha2::{Digest, Sha256};
            Sha256::digest(b"secret").iter().map(|b| format!("{b:02x}")).collect()
        };
        let verify: Verifier = Arc::new(move |t| http::verify_against_hash(&hash, t));
        let handler: Handler = Arc::new(move |b, m| {
            seen2.lock().unwrap().push(m.clone());
            protocol::handle(b, m, &defs(), &|_, a, c| Ok(json!({ "args": a, "client": c.client })))
        });
        let srv = http::start(0, verify, handler).unwrap();
        let mut r = Relay::new(srv.port(), "secret".into());
        r.relay_line(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","clientInfo":{"name":"Claude Desktop"}}}"#, &defs()).unwrap();
        assert_eq!(r.relay_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, &defs()), None);
        let out = r.relay_line(r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"echo","arguments":{"x":1}}}"#, &defs()).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["result"]["structuredContent"]["args"], json!({"x":1}));
        assert_eq!(v["result"]["structuredContent"]["client"], "Claude Desktop");
        // negotiated version is mirrored in the header afterwards
        assert_eq!(seen.lock().unwrap().last().unwrap().protocol_version.as_deref(), Some("2025-11-25"));
        assert_eq!(seen.lock().unwrap().last().unwrap().mcp_name.as_deref(), Some("echo"));

        let mut bad = Relay::new(srv.port(), "wrong".into());
        let out = bad.relay_line(r#"{"jsonrpc":"2.0","id":9,"method":"ping"}"#, &defs()).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["id"], 9);
        assert!(v["error"]["message"].as_str().unwrap().contains("token rejected"));
        assert_eq!(bad.relay_line(r#"{"jsonrpc":"2.0","method":"x"}"#, &defs()), None);
    }
}
