//! MCP audit log (table `audit` in `mcp.sqlite`). Stores metadata only: never rows, values or raw SQL.
//!
//! Public items (for T5/T6):
//! - `AuditEntry` (serialized to the UI, camelCase), `NewAudit` (input for `insert`)
//! - `insert(conn, &NewAudit)` (prunes to `AUDIT_KEEP`), `list(conn, Option<&str>, limit<=500)`, `clear(conn)`
//! - `fingerprint(sql_or_json) -> String` (literals blanked, whitespace collapsed, <=160 chars)

use rusqlite::{params, Connection};
use serde::Serialize;

pub use super::limits::AUDIT_KEEP;

const TARGET_MAX: usize = 200;
const FINGERPRINT_MAX: usize = 160;
const MESSAGE_MAX: usize = 200;
const LIST_MAX: u32 = 500;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: i64,
    pub at: i64,
    pub client: String,
    pub tool: String,
    pub connection_id: String,
    pub connection_name: String,
    pub target: String,
    pub rows: i64,
    pub truncated: bool,
    pub duration_ms: i64,
    /// "ok" | "error" | "denied"
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, Default)]
pub struct NewAudit {
    pub at: i64,
    pub client: String,
    pub tool: String,
    pub connection_id: String,
    pub connection_name: String,
    /// Table/collection/key pattern, or `fingerprint(..)` for free queries.
    pub target: String,
    pub rows: i64,
    pub truncated: bool,
    pub duration_ms: i64,
    pub status: String,
    pub message: String,
}

pub(crate) fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, client TEXT NOT NULL,
            tool TEXT NOT NULL, connection_id TEXT NOT NULL, connection_name TEXT NOT NULL,
            target TEXT NOT NULL, rows INTEGER NOT NULL, truncated INTEGER NOT NULL,
            duration_ms INTEGER NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS audit_conn ON audit(connection_id, id);",
    )
    .map_err(|e| e.to_string())
}

fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

pub fn insert(conn: &Connection, a: &NewAudit) -> Result<(), String> {
    let message = clip(&crate::diagnostics::sanitize(&a.message), MESSAGE_MAX);
    conn.execute(
        "INSERT INTO audit(at,client,tool,connection_id,connection_name,target,rows,truncated,duration_ms,status,message)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![
            a.at, clip(&a.client, 100), a.tool, a.connection_id, a.connection_name,
            clip(&a.target, TARGET_MAX), a.rows, a.truncated as i64, a.duration_ms, a.status, message
        ],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - ?1",
        params![AUDIT_KEEP as i64],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Newest first; `limit` is capped at 500.
pub fn list(conn: &Connection, connection_id: Option<&str>, limit: u32) -> Result<Vec<AuditEntry>, String> {
    let mut st = conn
        .prepare(
            "SELECT id,at,client,tool,connection_id,connection_name,target,rows,truncated,duration_ms,status,message
             FROM audit WHERE (?1 IS NULL OR connection_id = ?1) ORDER BY id DESC LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = st
        .query_map(params![connection_id, limit.clamp(1, LIST_MAX)], |r| {
            Ok(AuditEntry {
                id: r.get(0)?,
                at: r.get(1)?,
                client: r.get(2)?,
                tool: r.get(3)?,
                connection_id: r.get(4)?,
                connection_name: r.get(5)?,
                target: r.get(6)?,
                rows: r.get(7)?,
                truncated: r.get::<_, i64>(8)? != 0,
                duration_ms: r.get(9)?,
                status: r.get(10)?,
                message: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

pub fn clear(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM audit", []).map(|_| ()).map_err(|e| e.to_string())
}

/// Literal-free shape of a SQL text or JSON pipeline: comments removed, string/number literals
/// blanked to `?`, whitespace collapsed, cut to 160 chars. User values are never kept.
pub fn fingerprint(sql: &str) -> String {
    let c: Vec<char> = sql.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let next = c.get(i + 1).copied();
        match ch {
            '-' if next == Some('-') => {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
            }
            '#' => {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
            }
            '/' if next == Some('*') => {
                i += 2;
                while i < c.len() && !(c[i] == '*' && c.get(i + 1) == Some(&'/')) {
                    i += 1;
                }
                i += 2;
                out.push(' ');
            }
            '\'' | '"' => {
                // quoted run; doubled quote and backslash escapes stay inside
                i += 1;
                while i < c.len() {
                    if c[i] == '\\' {
                        i += 2;
                    } else if c[i] == ch {
                        if c.get(i + 1) == Some(&ch) {
                            i += 2;
                        } else {
                            break;
                        }
                    } else {
                        i += 1;
                    }
                }
                i += 1;
                out.push(ch);
                out.push('?');
                out.push(ch);
            }
            '$' if next == Some('$') => {
                i += 2;
                while i < c.len() && !(c[i] == '$' && c.get(i + 1) == Some(&'$')) {
                    i += 1;
                }
                i += 2;
                out.push('?');
            }
            d if d.is_ascii_digit() && !out.chars().last().is_some_and(|p| p.is_alphanumeric() || p == '_') => {
                while i < c.len() && (c[i].is_alphanumeric() || c[i] == '.' || c[i] == '_') {
                    i += 1;
                }
                out.push('?');
            }
            _ => {
                out.push(ch);
                i += 1;
            }
        }
    }
    clip(&out.split_whitespace().collect::<Vec<_>>().join(" "), FINGERPRINT_MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init_schema(&c).unwrap();
        c
    }
    fn na(conn_id: &str, n: i64) -> NewAudit {
        NewAudit {
            at: n,
            client: "Claude Code".into(),
            tool: "read_table".into(),
            connection_id: conn_id.into(),
            connection_name: conn_id.into(),
            target: "users".into(),
            rows: n,
            status: "ok".into(),
            ..Default::default()
        }
    }

    #[test]
    fn insert_list_order_filter_clear() {
        let c = db();
        for n in 1..=3 {
            insert(&c, &na(if n == 2 { "b" } else { "a" }, n)).unwrap();
        }
        let all = list(&c, None, 100).unwrap();
        assert_eq!(all.iter().map(|e| e.at).collect::<Vec<_>>(), vec![3, 2, 1]);
        let a = list(&c, Some("a"), 100).unwrap();
        assert_eq!(a.len(), 2);
        assert!(a.iter().all(|e| e.connection_id == "a"));
        assert_eq!(list(&c, None, 1).unwrap().len(), 1);
        clear(&c).unwrap();
        assert!(list(&c, None, 100).unwrap().is_empty());
    }

    #[test]
    fn prunes_to_keep() {
        let c = db();
        for n in 0..(AUDIT_KEEP as i64 + 10) {
            insert(&c, &na("a", n)).unwrap();
        }
        let n: i64 = c.query_row("SELECT COUNT(*) FROM audit", [], |r| r.get(0)).unwrap();
        assert_eq!(n, AUDIT_KEEP as i64);
        assert_eq!(list(&c, None, 1).unwrap()[0].at, AUDIT_KEEP as i64 + 9);
    }

    #[test]
    fn message_sanitized_and_clipped() {
        let c = db();
        let mut a = na("a", 1);
        a.message = format!("password=hunter2 {}", "x".repeat(500));
        a.target = "t".repeat(500);
        insert(&c, &a).unwrap();
        let e = &list(&c, None, 1).unwrap()[0];
        assert!(!e.message.contains("hunter2") && e.message.chars().count() <= 200);
        assert_eq!(e.target.chars().count(), 200);
    }

    #[test]
    fn fingerprint_drops_literals() {
        let f = fingerprint("SELECT * FROM users WHERE email = 'a@b.c' AND id = 42 AND n = 'it''s'  -- tail a@b.c\n /* c@d.e */");
        assert!(!f.contains("a@b.c") && !f.contains("c@d.e") && !f.contains("42") && !f.contains("s'"), "{f}");
        assert_eq!(f, "SELECT * FROM users WHERE email = '?' AND id = ? AND n = '?'");
        assert_eq!(fingerprint(r#"[{"$match":{"email":"x@y.z","n":12}}]"#), r#"[{"?":{"?":"?","?":?}}]"#.replace(r#""?":?"#, r#""?":?"#));
        assert!(!fingerprint("SELECT $$secret$$, t1.c2 FROM t1").contains("secret"));
        assert!(fingerprint("SELECT t1.c2 FROM t1").contains("t1.c2"));
        assert_eq!(fingerprint(&"a ".repeat(500)).chars().count(), 160);
    }
}
