//! Visual query builder persistence (`<app_data>/builder.sqlite`): saved queries + virtual relations.
//!
//! T9 wiring (lib.rs):
//! ```ignore
//! // setup(): let bs = builder_store::BuilderStore::open(&app_data.join("builder.sqlite"))?; app.manage(bs);
//! // generate_handler![ ..., builder_store::builder_list, builder_store::builder_save, builder_store::builder_delete ]
//! // delete_connection(): builder.forget_connection(&id);  (State<'_, BuilderStore>)
//! ```
use crate::AppState;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use tauri::State;

const MAX_JSON: usize = 512 * 1024;
const MAX_NAME: usize = 120;
const MAX_ID: usize = 64;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BuilderItem {
    pub id: String,
    pub connection_id: String,
    pub kind: String,
    pub name: String,
    pub json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

pub struct BuilderStore(Mutex<Connection>);

fn e(x: impl ToString) -> String {
    x.to_string()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl BuilderStore {
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::init(Connection::open(path).map_err(e)?)
    }

    fn init(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS items(
               id TEXT PRIMARY KEY, connection_id TEXT NOT NULL,
               kind TEXT NOT NULL CHECK (kind IN ('query','relation')),
               name TEXT NOT NULL, json TEXT NOT NULL,
               created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS items_conn ON items(connection_id, kind);",
        )
        .map_err(e)?;
        Ok(Self(Mutex::new(conn)))
    }

    pub fn list(&self, connection_id: &str, kind: &str) -> Result<Vec<BuilderItem>, String> {
        check_kind(kind)?;
        let c = self.0.lock().map_err(e)?;
        let mut st = c
            .prepare(
                "SELECT id,connection_id,kind,name,json,created_at,updated_at FROM items
                 WHERE connection_id=?1 AND kind=?2 ORDER BY updated_at DESC, rowid DESC",
            )
            .map_err(e)?;
        let rows = st
            .query_map(params![connection_id, kind], |r| {
                Ok(BuilderItem {
                    id: r.get(0)?,
                    connection_id: r.get(1)?,
                    kind: r.get(2)?,
                    name: r.get(3)?,
                    json: r.get(4)?,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                })
            })
            .map_err(e)?;
        rows.collect::<Result<_, _>>().map_err(e)
    }

    /// Validates and upserts; `id == ""` creates. Timestamps are set here.
    pub fn save(&self, mut it: BuilderItem) -> Result<BuilderItem, String> {
        check_kind(&it.kind)?;
        it.name = it.name.trim().to_string();
        let n = it.name.chars().count();
        if n == 0 || n > MAX_NAME {
            return Err(format!("name must be 1..{MAX_NAME} characters"));
        }
        if it.id.len() > MAX_ID || it.connection_id.is_empty() || it.connection_id.len() > MAX_ID {
            return Err("invalid id".into());
        }
        if it.json.len() > MAX_JSON {
            return Err("item is too large (max 512 KiB)".into());
        }
        match serde_json::from_str::<serde_json::Value>(&it.json) {
            Ok(v) if v.is_object() && v.get("version").is_some_and(|x| x.is_number()) => {}
            _ => return Err("item json must be an object with a numeric version".into()),
        }
        let c = self.0.lock().map_err(e)?;
        let now = now_ms();
        let existing: Option<(String, String, i64)> = if it.id.is_empty() {
            None
        } else {
            c.query_row("SELECT connection_id,kind,created_at FROM items WHERE id=?1", [&it.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .ok()
        };
        if let Some((cid, kind, created)) = &existing {
            if *cid != it.connection_id || *kind != it.kind {
                return Err("item belongs to another connection".into());
            }
            it.created_at = *created;
        } else {
            it.id = uuid::Uuid::new_v4().to_string();
            it.created_at = now;
        }
        let clash: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM items WHERE connection_id=?1 AND kind=?2 AND lower(name)=lower(?3) AND id<>?4)",
                params![it.connection_id, it.kind, it.name, it.id],
                |r| r.get(0),
            )
            .map_err(e)?;
        if clash {
            let what = if it.kind == "query" { "saved query" } else { "relation" };
            return Err(format!("a {what} named \"{}\" already exists", it.name));
        }
        it.updated_at = now;
        c.execute(
            "INSERT INTO items(id,connection_id,kind,name,json,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, json=excluded.json, updated_at=excluded.updated_at",
            params![it.id, it.connection_id, it.kind, it.name, it.json, it.created_at, it.updated_at],
        )
        .map_err(e)?;
        Ok(it)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.0.lock().map_err(e)?.execute("DELETE FROM items WHERE id=?1", [id]).map_err(e)?;
        Ok(())
    }

    /// Best effort, called when a connection is deleted.
    pub fn forget_connection(&self, id: &str) {
        if let Ok(c) = self.0.lock() {
            let _ = c.execute("DELETE FROM items WHERE connection_id=?1", [id]);
        }
    }
}

fn check_kind(k: &str) -> Result<(), String> {
    if k == "query" || k == "relation" { Ok(()) } else { Err("invalid kind".into()) }
}

#[tauri::command]
pub fn builder_list(bs: State<'_, BuilderStore>, connection_id: String, kind: String) -> Result<Vec<BuilderItem>, String> {
    bs.list(&connection_id, &kind)
}

#[tauri::command]
pub fn builder_save(bs: State<'_, BuilderStore>, app: State<'_, AppState>, item: BuilderItem) -> Result<BuilderItem, String> {
    app.store.lock().map_err(e)?.get(&item.connection_id).map_err(|_| "unknown connection")?;
    bs.save(item)
}

#[tauri::command]
pub fn builder_delete(bs: State<'_, BuilderStore>, id: String) -> Result<(), String> {
    bs.delete(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn st() -> BuilderStore {
        BuilderStore::init(Connection::open_in_memory().unwrap()).unwrap()
    }
    fn item(conn: &str, kind: &str, name: &str) -> BuilderItem {
        BuilderItem { id: String::new(), connection_id: conn.into(), kind: kind.into(), name: name.into(), json: r#"{"version":1}"#.into(), created_at: 0, updated_at: 0 }
    }

    #[test]
    fn save_list_update_delete() {
        let s = st();
        let a = s.save(item("c1", "query", " Q ")).unwrap();
        assert_eq!(a.name, "Q");
        assert!(!a.id.is_empty());
        let mut u = a.clone();
        u.name = "Q2".into();
        let u = s.save(u).unwrap();
        assert_eq!(u.created_at, a.created_at);
        assert_eq!(s.list("c1", "query").unwrap().len(), 1);
        assert!(s.list("c1", "relation").unwrap().is_empty());
        s.delete(&a.id).unwrap();
        assert!(s.list("c1", "query").unwrap().is_empty());
    }

    #[test]
    fn validation() {
        let s = st();
        assert!(s.save(item("c1", "bogus", "x")).is_err());
        assert!(s.save(item("c1", "query", "  ")).is_err());
        assert!(s.save(item("c1", "query", &"n".repeat(121))).is_err());
        let mut i = item("c1", "query", "x");
        i.json = "[1]".into();
        assert!(s.save(i.clone()).is_err());
        i.json = r#"{"version":"1"}"#.into();
        assert!(s.save(i.clone()).is_err());
        i.json = format!(r#"{{"version":1,"p":"{}"}}"#, "a".repeat(MAX_JSON));
        assert!(s.save(i).is_err());
        assert!(s.list("c1", "nope").is_err());
    }

    #[test]
    fn unique_name_per_connection_and_kind() {
        let s = st();
        s.save(item("c1", "query", "Foo")).unwrap();
        let err = s.save(item("c1", "query", "foo")).unwrap_err();
        assert_eq!(err, "a saved query named \"foo\" already exists");
        assert!(s.save(item("c1", "relation", "foo")).is_ok());
        assert!(s.save(item("c2", "query", "foo")).is_ok());
    }

    #[test]
    fn cannot_hijack_other_connection() {
        let s = st();
        let a = s.save(item("c1", "query", "a")).unwrap();
        let mut h = item("c2", "query", "a");
        h.id = a.id.clone();
        assert!(s.save(h).is_err());
        assert_eq!(s.list("c1", "query").unwrap()[0].name, "a");
    }

    #[test]
    fn forget_connection_removes_only_that_one() {
        let s = st();
        s.save(item("c1", "query", "a")).unwrap();
        s.save(item("c1", "relation", "r")).unwrap();
        s.save(item("c2", "query", "a")).unwrap();
        s.forget_connection("c1");
        assert!(s.list("c1", "query").unwrap().is_empty());
        assert!(s.list("c1", "relation").unwrap().is_empty());
        assert_eq!(s.list("c2", "query").unwrap().len(), 1);
    }

    #[test]
    fn connection_export_does_not_include_builder_data() {
        let src = include_str!("connections_io.rs");
        assert!(!src.to_lowercase().contains("builder"));
    }
}
