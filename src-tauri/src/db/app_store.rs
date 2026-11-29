use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

use super::config::ConnectionConfig;
use super::permissions::Permissions;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedConnection {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub is_favorite: bool,
    pub accent_color: String,
    pub config: ConnectionConfig,
    pub permissions: Permissions,
}

pub struct AppStore {
    conn: Connection,
    data_dir: PathBuf,
}

impl AppStore {
    pub fn open(data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
        let db_path = data_dir.join("app.sqlite");
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        let store = Self { conn, data_dir };
        store.migrate()?;
        store.seed_starter_if_empty()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS connections (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    path TEXT,
                    is_favorite INTEGER NOT NULL DEFAULT 0,
                    accent_color TEXT NOT NULL DEFAULT '#2563eb',
                    config_json TEXT,
                    permissions_json TEXT
                );",
            )
            .map_err(|e| e.to_string())?;

        // Add new columns if upgrading from v1
        let _ = self.conn.execute(
            "ALTER TABLE connections ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = self
            .conn
            .execute("ALTER TABLE connections ADD COLUMN config_json TEXT", []);
        let _ = self.conn.execute(
            "ALTER TABLE connections ADD COLUMN permissions_json TEXT",
            [],
        );
        let _ = self.conn.execute(
            "ALTER TABLE connections ADD COLUMN accent_color TEXT NOT NULL DEFAULT '#2563eb'",
            [],
        );

        // Migrate path → config_json
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, path FROM connections
                 WHERE (config_json IS NULL OR config_json = '') AND path IS NOT NULL AND path != ''",
            )
            .map_err(|e| e.to_string())?;
        let legacy: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);

        let full_perms = serde_json::to_string(&Permissions::default()).map_err(|e| e.to_string())?;
        for (id, path) in legacy {
            let cfg = serde_json::to_string(&ConnectionConfig::sqlite_path(&path))
                .map_err(|e| e.to_string())?;
            self.conn
                .execute(
                    "UPDATE connections SET config_json = ?1, permissions_json = COALESCE(permissions_json, ?2) WHERE id = ?3",
                    params![cfg, full_perms, id],
                )
                .map_err(|e| e.to_string())?;
        }

        self.conn
            .execute(
                "UPDATE connections SET permissions_json = ?1 WHERE permissions_json IS NULL OR permissions_json = ''",
                params![full_perms],
            )
            .map_err(|e| e.to_string())?;

        // Older builds had path TEXT NOT NULL (SQLite-only). Rebuild so server engines can omit path.
        self.migrate_path_nullable()?;
        self.migrate_drop_categories()?;

        Ok(())
    }

    fn migrate_path_nullable(&self) -> Result<(), String> {
        let notnull: i64 = self
            .conn
            .query_row(
                "SELECT \"notnull\" FROM pragma_table_info('connections') WHERE name = 'path'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if notnull == 0 {
            return Ok(());
        }

        self.conn
            .execute_batch(
                "BEGIN;
                 CREATE TABLE connections_new (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    path TEXT,
                    is_favorite INTEGER NOT NULL DEFAULT 0,
                    accent_color TEXT NOT NULL DEFAULT '#2563eb',
                    config_json TEXT,
                    permissions_json TEXT
                 );
                 INSERT INTO connections_new (
                    id, name, engine, path, is_favorite,
                    accent_color, config_json, permissions_json
                 )
                 SELECT
                    id, name, engine,
                    NULLIF(path, ''),
                    is_favorite,
                    COALESCE(NULLIF(accent_color, ''), '#2563eb'),
                    config_json, permissions_json
                 FROM connections;
                 DROP TABLE connections;
                 ALTER TABLE connections_new RENAME TO connections;
                 COMMIT;",
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removed the Categories feature: rebuild `connections` without `category_id`, then drop `categories`.
    fn migrate_drop_categories(&self) -> Result<(), String> {
        let has_col: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('connections') WHERE name = 'category_id'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if has_col > 0 {
            self.conn
                .execute_batch(
                    "BEGIN;
                     CREATE TABLE connections_new (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        engine TEXT NOT NULL,
                        path TEXT,
                        is_favorite INTEGER NOT NULL DEFAULT 0,
                        accent_color TEXT NOT NULL DEFAULT '#2563eb',
                        config_json TEXT,
                        permissions_json TEXT
                     );
                     INSERT INTO connections_new (
                        id, name, engine, path, is_favorite,
                        accent_color, config_json, permissions_json
                     )
                     SELECT
                        id, name, engine, NULLIF(path, ''), is_favorite,
                        COALESCE(NULLIF(accent_color, ''), '#2563eb'),
                        config_json, permissions_json
                     FROM connections;
                     DROP TABLE connections;
                     ALTER TABLE connections_new RENAME TO connections;
                     COMMIT;",
                )
                .map_err(|e| e.to_string())?;
        }
        self.conn
            .execute_batch("DROP TABLE IF EXISTS categories;")
            .map_err(|e| e.to_string())
    }

    fn seed_starter_if_empty(&self) -> Result<(), String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if count > 0 {
            return Ok(());
        }

        let starter_path = self.data_dir.join("starter.sqlite");
        create_starter_db(&starter_path)?;
        let id = Uuid::new_v4().to_string();
        let cfg = ConnectionConfig::sqlite_path(starter_path.to_string_lossy());
        let cfg_json = serde_json::to_string(&cfg).map_err(|e| e.to_string())?;
        let perms_json =
            serde_json::to_string(&Permissions::default()).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT INTO connections (id, name, engine, path, is_favorite, accent_color, config_json, permissions_json)
                 VALUES (?1, ?2, 'sqlite', ?3, 1, '#2563eb', ?4, ?5)",
                params![
                    id,
                    "Starter SQLite",
                    starter_path.to_string_lossy().to_string(),
                    cfg_json,
                    perms_json
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn map_row(r: &rusqlite::Row<'_>) -> Result<SavedConnection, rusqlite::Error> {
        let config_json: Option<String> = r.get(4)?;
        let permissions_json: Option<String> = r.get(5)?;
        let path: Option<String> = r.get(6)?;
        let accent: Option<String> = r.get(7)?;
        let config = if let Some(j) = config_json.filter(|s| !s.is_empty()) {
            serde_json::from_str(&j).unwrap_or_default()
        } else if let Some(p) = path {
            ConnectionConfig::sqlite_path(p)
        } else {
            ConnectionConfig::default()
        };
        let permissions = permissions_json
            .as_deref()
            .and_then(|j| serde_json::from_str(j).ok())
            .unwrap_or_default();
        let fav: i64 = r.get(3)?;
        Ok(SavedConnection {
            id: r.get(0)?,
            name: r.get(1)?,
            engine: r.get(2)?,
            is_favorite: fav != 0,
            accent_color: accent
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "#2563eb".into()),
            config,
            permissions,
        })
    }

    pub fn list(&self) -> Result<Vec<SavedConnection>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT c.id, c.name, c.engine,
                        c.is_favorite, c.config_json, c.permissions_json, c.path,
                        c.accent_color
                 FROM connections c
                 ORDER BY c.is_favorite DESC, c.name COLLATE NOCASE",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get(&self, id: &str) -> Result<SavedConnection, String> {
        self.conn
            .query_row(
                "SELECT c.id, c.name, c.engine,
                        c.is_favorite, c.config_json, c.permissions_json, c.path,
                        c.accent_color
                 FROM connections c
                 WHERE c.id = ?1",
                params![id],
                Self::map_row,
            )
            .map_err(|e| e.to_string())
    }

    pub fn save(
        &self,
        name: &str,
        engine: &str,
        is_favorite: bool,
        accent_color: &str,
        config: &ConnectionConfig,
        permissions: &Permissions,
    ) -> Result<SavedConnection, String> {
        validate_engine(engine)?;
        let id = Uuid::new_v4().to_string();
        let cfg_json = serde_json::to_string(config).map_err(|e| e.to_string())?;
        let perms_json = serde_json::to_string(permissions).map_err(|e| e.to_string())?;
        // Keep a legacy path column for SQLite; server engines leave it null/empty.
        let path = config.path.as_deref().filter(|p| !p.is_empty());
        let accent = normalize_accent(accent_color);
        self.conn
            .execute(
                "INSERT INTO connections (id, name, engine, path, is_favorite, accent_color, config_json, permissions_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id,
                    name,
                    engine,
                    path,
                    if is_favorite { 1 } else { 0 },
                    accent,
                    cfg_json,
                    perms_json
                ],
            )
            .map_err(|e| e.to_string())?;
        self.get(&id)
    }

    pub fn update(
        &self,
        id: &str,
        name: &str,
        engine: &str,
        is_favorite: bool,
        accent_color: &str,
        config: &ConnectionConfig,
        permissions: &Permissions,
    ) -> Result<(), String> {
        validate_engine(engine)?;
        let cfg_json = serde_json::to_string(config).map_err(|e| e.to_string())?;
        let perms_json = serde_json::to_string(permissions).map_err(|e| e.to_string())?;
        let accent = normalize_accent(accent_color);
        let n = self
            .conn
            .execute(
                "UPDATE connections SET name=?1, engine=?2, path=?3,
                 is_favorite=?4, accent_color=?5, config_json=?6, permissions_json=?7 WHERE id=?8",
                params![
                    name,
                    engine,
                    config.path.as_deref().filter(|p| !p.is_empty()),
                    if is_favorite { 1 } else { 0 },
                    accent,
                    cfg_json,
                    perms_json,
                    id
                ],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("connection not found".into());
        }
        Ok(())
    }

    pub fn set_favorite(&self, id: &str, is_favorite: bool) -> Result<(), String> {
        let n = self
            .conn
            .execute(
                "UPDATE connections SET is_favorite = ?1 WHERE id = ?2",
                params![if is_favorite { 1 } else { 0 }, id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("connection not found".into());
        }
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM connections WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn validate_engine(engine: &str) -> Result<(), String> {
    match engine {
        "sqlite" | "duckdb" | "postgres" | "mysql" | "mariadb" | "mssql" | "mongodb" | "redis" | "clickhouse" => Ok(()),
        _ => Err(format!("unsupported engine: {engine}")),
    }
}

fn normalize_accent(color: &str) -> String {
    let c = color.trim();
    if c.starts_with('#') && (c.len() == 7 || c.len() == 4) {
        c.to_string()
    } else {
        "#2563eb".into()
    }
}

fn create_starter_db(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Ok(());
    }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE TABLE users (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT
        );
        CREATE TABLE notes (
            id INTEGER PRIMARY KEY,
            user_id INTEGER REFERENCES users(id),
            title TEXT NOT NULL,
            body TEXT
        );
        INSERT INTO users (name, email) VALUES
            ('Ada Lovelace', 'ada@example.com'),
            ('Alan Turing', 'alan@example.com'),
            ('Grace Hopper', 'grace@example.com');
        INSERT INTO notes (user_id, title, body) VALUES
            (1, 'Algorithms', 'Notes on analytical engine'),
            (2, 'Enigma', 'Breaking codes'),
            (3, 'COBOL', 'Business oriented language');",
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{validate_engine, AppStore};
    use rusqlite::Connection;
    use std::path::PathBuf;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("redb-appstore-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn seed_old(dir: &PathBuf, path_decl: &str) {
        let c = Connection::open(dir.join("app.sqlite")).unwrap();
        c.execute_batch(&format!(
            "CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 0);
             INSERT INTO categories VALUES ('cat1', 'Work', 1);
             CREATE TABLE connections (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, engine TEXT NOT NULL, path {path_decl},
                category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                accent_color TEXT NOT NULL DEFAULT '#2563eb', config_json TEXT, permissions_json TEXT);
             INSERT INTO connections VALUES ('c1', 'Mine', 'sqlite', '/x/y.db', 'cat1', 1, '#ff0000',
                '{{\"path\":\"/x/y.db\"}}', '{{}}');"
        ))
        .unwrap();
    }

    fn assert_migrated(dir: &PathBuf) {
        let store = AppStore::open(dir.clone()).unwrap();
        let n = |sql: &str| -> i64 { store.conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(n("SELECT COUNT(*) FROM pragma_table_info('connections') WHERE name='category_id'"), 0);
        assert_eq!(n("SELECT COUNT(*) FROM sqlite_master WHERE name='categories'"), 0);
        let row: (String, String, String, Option<String>, i64, String, Option<String>, Option<String>) = store
            .conn
            .query_row(
                "SELECT id, name, engine, path, is_favorite, accent_color, config_json, permissions_json FROM connections WHERE id='c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
            )
            .unwrap();
        assert_eq!(row.0, "c1");
        assert_eq!(row.1, "Mine");
        assert_eq!(row.2, "sqlite");
        assert_eq!(row.3.as_deref(), Some("/x/y.db"));
        assert_eq!(row.4, 1);
        assert_eq!(row.5, "#ff0000");
        assert!(row.6.unwrap().contains("/x/y.db"));
        assert!(row.7.is_some());
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn drops_categories_from_not_null_path_schema() {
        let d = tmp("a");
        seed_old(&d, "TEXT NOT NULL");
        assert_migrated(&d);
        assert_migrated(&d); // second open is a no-op
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn drops_categories_from_nullable_path_schema() {
        let d = tmp("b");
        seed_old(&d, "TEXT");
        assert_migrated(&d);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn fresh_db_has_no_categories() {
        let d = tmp("c");
        let store = AppStore::open(d.clone()).unwrap();
        let n: i64 = store
            .conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM pragma_table_info('connections') WHERE name='category_id') + (SELECT COUNT(*) FROM sqlite_master WHERE name='categories')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 0);
        drop(store);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn accepts_every_persisted_engine() {
        for engine in ["sqlite", "postgres", "mysql", "mariadb", "mssql", "mongodb", "redis"] {
            assert!(validate_engine(engine).is_ok(), "{engine} should be supported");
        }
        assert_eq!(
            validate_engine("unknown").unwrap_err(),
            "unsupported engine: unknown"
        );
    }
}
