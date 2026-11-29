use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    pub allow_select: bool,
    pub allow_insert: bool,
    pub allow_update: bool,
    pub allow_delete: bool,
    pub allow_ddl: bool,
}

impl Default for Permissions {
    fn default() -> Self {
        Self {
            allow_select: true,
            allow_insert: true,
            allow_update: true,
            allow_delete: true,
            allow_ddl: true,
        }
    }
}

impl Permissions {
    #[allow(dead_code)]
    pub fn is_restricted(&self) -> bool {
        !(self.allow_select
            && self.allow_insert
            && self.allow_update
            && self.allow_delete
            && self.allow_ddl)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlKind {
    Select,
    Insert,
    Update,
    Delete,
    Ddl,
    Merge,
    Other,
}

pub fn classify_sql(sql: &str) -> Result<SqlKind, String> {
    let trimmed = strip_leading_noise(sql);
    if trimmed.is_empty() {
        return Err("empty SQL".into());
    }
    // Stored routines / triggers / events legitimately contain `;` inside BEGIN … END.
    // They are a single CREATE statement and need DDL permission (checked by the caller).
    let compound = is_compound_create(trimmed);
    // reject multi-statement for permission clarity (`;` in literals/comments is ignored)
    if !compound && statement_count(trimmed) > 1 {
        return Err("multiple statements are not allowed".into());
    }

    let first = first_keyword(trimmed)?;
    Ok(match first.as_str() {
        "select" | "with" | "values" | "show" | "describe" | "desc" | "explain" | "pragma"
        | "from" | "summarize" => {
            if let Some(k) = embedded_write(sql) {
                k
            } else if has_side_effect_call(sql) || is_pragma_write(sql) {
                SqlKind::Ddl
            } else {
                SqlKind::Select
            }
        }
        "insert" | "replace" => SqlKind::Insert,
        "update" => SqlKind::Update,
        "merge" => SqlKind::Merge,
        "delete" => SqlKind::Delete,
        "create" | "alter" | "drop" | "truncate" | "rename" | "comment" | "grant" | "revoke"
        | "analyze" | "vacuum" | "reindex" | "attach" | "detach" => SqlKind::Ddl,
        _ => SqlKind::Other,
    })
}

pub fn assert_sql_allowed(perms: &Permissions, sql: &str) -> Result<(), String> {
    match classify_sql(sql)? {
        SqlKind::Select => {
            if !perms.allow_select {
                return Err("SELECT (and read queries) are disabled for this connection".into());
            }
        }
        SqlKind::Insert => {
            if !perms.allow_insert {
                return Err("INSERT is disabled for this connection".into());
            }
            if !perms.allow_update && is_upsert(sql) {
                return Err("UPDATE is disabled for this connection (upsert needs it)".into());
            }
        }
        SqlKind::Merge => {
            if !perms.allow_insert || !perms.allow_update {
                return Err("MERGE needs INSERT and UPDATE on this connection".into());
            }
        }
        SqlKind::Update => {
            if !perms.allow_update {
                return Err("UPDATE is disabled for this connection".into());
            }
        }
        SqlKind::Delete => {
            if !perms.allow_delete {
                return Err("DELETE is disabled for this connection".into());
            }
        }
        SqlKind::Ddl => {
            if !perms.allow_ddl {
                return Err("DDL is disabled for this connection".into());
            }
        }
        SqlKind::Other => {
            if !perms.allow_ddl {
                return Err("this statement is blocked by connection permissions".into());
            }
        }
    }
    Ok(())
}

/// Blanks out literals, quoted identifiers and comments so only code remains.
/// `mysql` = backslash escapes, `--` needs a following space, no `[…]` / `$tag$` quoting;
/// otherwise standard/PG/mssql rules. Callers check both readings (a statement is only
/// trusted if neither reading sees more than one), since the engine is unknown here.
fn mask_literals(sql: &str, mysql: bool) -> String {
    mask_impl(sql, mysql, false)
}

/// `keep_ident` keeps the text of `"…"` (non-mysql) and `` `…` `` identifiers (quotes dropped),
/// so a quoted function name like `"pg_terminate_backend"(1)` is still visible.
fn mask_impl(sql: &str, mysql: bool, keep_ident: bool) -> String {
    let c: Vec<char> = sql.chars().collect();
    let n = c.len();
    let mut out = String::with_capacity(n);
    let mut i = 0;
    while i < n {
        let ch = c[i];
        let next = c.get(i + 1).copied();
        if ch == '-' && next == Some('-') && (!mysql || c.get(i + 2).map_or(true, |x| x.is_whitespace())) {
            while i < n && c[i] != '\n' {
                i += 1;
            }
            out.push(' ');
        } else if ch == '/' && next == Some('*') {
            i += 2;
            while i < n && !(c[i] == '*' && c.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i = (i + 2).min(n);
            out.push(' ');
        } else if ch == '\'' || ch == '"' || ch == '`' {
            i += 1;
            let start = i;
            while i < n {
                if mysql && ch != '`' && c[i] == '\\' {
                    i += 2;
                } else if c[i] == ch {
                    if c.get(i + 1) == Some(&ch) {
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            out.push(' ');
            if keep_ident && (ch == '`' || (ch == '"' && !mysql)) {
                out.extend(c[start..i.min(n)].iter().filter(|&&x| x != ch));
                out.push(' ');
            }
        } else if ch == '[' && !mysql {
            while i < n && c[i] != ']' {
                i += 1;
            }
            i = (i + 1).min(n);
            out.push(' ');
        } else if ch == '$' && !mysql && !out.ends_with(|x: char| x.is_alphanumeric() || x == '_') {
            let mut j = i + 1;
            while j < n && (c[j].is_alphanumeric() || c[j] == '_') {
                j += 1;
            }
            let is_tag = j < n && c[j] == '$' && (j == i + 1 || !c[i + 1].is_ascii_digit());
            if is_tag {
                let tag = &c[i..=j];
                let mut k = j + 1;
                while k < n && !c[k..].starts_with(tag) {
                    k += 1;
                }
                i = (k + tag.len()).min(n);
                out.push(' ');
            } else {
                out.push('$');
                i += 1;
            }
        } else {
            out.push(ch);
            i += 1;
        }
    }
    out
}

/// Functions / clauses that mutate state or touch the server from inside a plain read.
const SIDE_EFFECT_FNS: &[&str] = &[
    "pg_terminate_backend", "pg_cancel_backend", "pg_stat_statements_reset", "pg_stat_reset",
    "pg_stat_reset_shared", "pg_stat_reset_single_table_counters", "pg_reload_conf",
    "pg_rotate_logfile", "pg_switch_wal", "pg_switch_xlog", "pg_drop_replication_slot",
    "pg_create_restore_point", "pg_create_physical_replication_slot",
    "pg_create_logical_replication_slot", "lo_import", "lo_export", "lo_unlink", "lo_create",
    "pg_read_file", "pg_read_binary_file", "pg_ls_dir", "dblink_exec", "dblink", "set_config",
    "nextval", "setval", "load_file", "xp_cmdshell", "sp_executesql", "sp_configure",
    "sp_oacreate",
    // ClickHouse table functions reaching files / network (SSRF) from a plain SELECT
    "urlcluster", "url", "filecluster", "file", "s3cluster", "s3", "hdfscluster", "hdfs",
    "remotesecure", "remote", "clusterallreplicas", "cluster", "mysql", "postgresql", "mongodb",
    "redis", "jdbc", "odbc", "sqlite", "azureblobstorage", "gcs", "deltalake", "iceberg", "hudi",
    "executable", "input",
];

/// A read statement that calls a side-effect function (word-boundary, optional schema prefix,
/// followed by `(`) or writes to a file (`INTO OUTFILE|DUMPFILE`) needs DDL permission.
/// Literals and comments are masked; checked under both readings like `statement_count`.
fn has_side_effect_call(sql: &str) -> bool {
    [true, false].iter().any(|&m| {
        let t = mask_impl(sql, m, true).to_ascii_lowercase();
        let norm = t.split_whitespace().collect::<Vec<_>>().join(" ");
        if norm.contains(" into outfile") || norm.contains(" into dumpfile") {
            return true;
        }
        let ident = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
        SIDE_EFFECT_FNS.iter().any(|name| {
            t.match_indices(name).any(|(pos, _)| {
                !t[..pos].chars().next_back().map_or(false, ident)
                    && t[pos + name.len()..].trim_start().starts_with('(')
            })
        })
    })
}

/// Lowercased code with literals, quoted identifiers and comments blanked, under both
/// readings (`[mysql, standard]`). Callers must check both.
pub(crate) fn code_readings(sql: &str) -> [String; 2] {
    [true, false].map(|m| mask_impl(sql, m, false).to_ascii_lowercase())
}

/// Like `code_readings` but quoted identifiers keep their text (quotes dropped), so
/// `"pg_read_file"(x)` stays visible as a call.
pub(crate) fn code_readings_keep_ident(sql: &str) -> [String; 2] {
    [true, false].map(|m| mask_impl(sql, m, true).to_ascii_lowercase())
}

/// Identifier-like words of masked code: `(word, next non-space char)`; a word right after
/// `@` (variable) is skipped.
pub(crate) fn code_words(t: &str) -> Vec<(&str, Option<char>)> {
    let ident = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (i, c) in t.char_indices().chain(std::iter::once((t.len(), ' '))) {
        match (start, ident(c)) {
            (None, true) => start = Some(i),
            (Some(s), false) => {
                start = None;
                if !t[..s].ends_with('@') {
                    out.push((&t[s..i], t[i..].chars().find(|x| !x.is_whitespace())));
                }
            }
            _ => {}
        }
    }
    out
}

/// A read statement (`SELECT`/`WITH`/`FROM`) that hides a write: data-modifying CTE
/// (`WITH x AS (DELETE …)`), `FOR UPDATE` row locks, or `SELECT … INTO <table>` (creates one).
fn embedded_write(sql: &str) -> Option<SqlKind> {
    for t in code_readings(sql) {
        let w = code_words(&t);
        for (i, (word, next)) in w.iter().enumerate() {
            let call = *next == Some('(');
            match *word {
                "delete" => return Some(SqlKind::Delete),
                "update" if !call => return Some(SqlKind::Update),
                "insert" if !call => return Some(SqlKind::Insert),
                "merge" if !call => return Some(SqlKind::Merge),
                _ => {}
            }
            // INTO @var / OUTFILE / DUMPFILE are not table creation (OUTFILE is Ddl elsewhere).
            if *word == "into" && *next != Some('@') && !matches!(w.get(i + 1), Some(("outfile" | "dumpfile", _))) {
                return Some(SqlKind::Ddl);
            }
        }
    }
    None
}

/// `PRAGMA x = v` (SQLite/DuckDB) changes settings; reading `PRAGMA x` / `PRAGMA f(t)` is fine.
fn is_pragma_write(sql: &str) -> bool {
    first_keyword(strip_leading_noise(sql)).map_or(false, |k| k == "pragma")
        && mask_literals(sql, false).contains('=')
}

/// Max non-empty statement count over both readings (see `mask_literals`).
fn statement_count(sql: &str) -> usize {
    [true, false]
        .iter()
        .map(|&m| mask_literals(sql, m).split(';').filter(|s| !s.trim().is_empty()).count())
        .max()
        .unwrap_or(0)
}

/// Upserts also overwrite existing rows, so they need UPDATE on top of INSERT.
fn is_upsert(sql: &str) -> bool {
    let first = first_keyword(strip_leading_noise(sql)).unwrap_or_default();
    first == "replace"
        || [true, false].iter().any(|&m| {
            let norm = format!(
                " {}",
                mask_literals(sql, m).to_ascii_lowercase().split_whitespace().collect::<Vec<_>>().join(" ")
            );
            norm.contains(" on duplicate key update") || norm.contains(" do update")
        })
}

/// Operation class for engines without SQL (MongoDB, Redis).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpKind {
    Read,
    Insert,
    Update,
    Delete,
    Ddl,
}

pub fn assert_op_allowed(perms: &Permissions, op: OpKind) -> Result<(), String> {
    let (ok, what) = match op {
        OpKind::Read => (perms.allow_select, "Reads"),
        OpKind::Insert => (perms.allow_insert, "Inserts"),
        OpKind::Update => (perms.allow_update, "Updates"),
        OpKind::Delete => (perms.allow_delete, "Deletes"),
        OpKind::Ddl => (perms.allow_ddl, "Schema / admin changes"),
    };
    if ok {
        Ok(())
    } else {
        Err(format!("{what} are disabled for this connection"))
    }
}

/// `CREATE [OR REPLACE] [DEFINER=…] PROCEDURE|FUNCTION|TRIGGER|EVENT …`
fn is_compound_create(sql: &str) -> bool {
    let mut words = sql
        .split_whitespace()
        .map(|w| w.to_ascii_lowercase());
    if words.next().as_deref() != Some("create") {
        return false;
    }
    // The compound body must be the last thing in the text (guards `…END; DELETE …`).
    let body_end = sql.trim_end().trim_end_matches(';').trim_end().to_ascii_lowercase();
    if !body_end.ends_with("end") {
        return false;
    }
    for w in words.take(6) {
        if w.starts_with("definer=") || w == "or" || w == "replace" || w == "definer" {
            continue;
        }
        return matches!(w.as_str(), "procedure" | "function" | "trigger" | "event");
    }
    false
}

fn strip_leading_noise(sql: &str) -> &str {
    let mut s = sql.trim_start();
    loop {
        if s.starts_with("--") {
            if let Some(pos) = s.find('\n') {
                s = s[pos + 1..].trim_start();
                continue;
            }
            return "";
        }
        if s.starts_with("/*") {
            if let Some(pos) = s.find("*/") {
                s = s[pos + 2..].trim_start();
                continue;
            }
            return "";
        }
        break;
    }
    s
}

fn first_keyword(sql: &str) -> Result<String, String> {
    let mut out = String::new();
    for c in sql.chars() {
        if c.is_ascii_alphabetic() || c == '_' {
            out.push(c.to_ascii_lowercase());
        } else if out.is_empty() {
            if c.is_whitespace() {
                continue;
            }
            break;
        } else {
            break;
        }
    }
    if out.is_empty() {
        return Err("could not classify SQL".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_compound_routine_create() {
        let p = Permissions::default();
        assert!(assert_sql_allowed(
            &p,
            "CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END"
        )
        .is_ok());
        assert!(assert_sql_allowed(&p, "SELECT 1; DROP TABLE x").is_err());
        let mut no_ddl = Permissions::default();
        no_ddl.allow_ddl = false;
        assert!(assert_sql_allowed(&no_ddl, "CREATE PROCEDURE p() BEGIN SELECT 1; END").is_err());
    }

    #[test]
    fn blocks_delete_when_disabled() {
        let mut p = Permissions::default();
        p.allow_delete = false;
        assert!(assert_sql_allowed(&p, "DELETE FROM users").is_err());
        assert!(assert_sql_allowed(&p, "UPDATE users SET x=1").is_ok());
    }

    #[test]
    fn permission_matrix() {
        let mut p = Permissions::default();
        p.allow_select = false;
        assert!(assert_sql_allowed(&p, "SELECT 1").is_err());
        assert!(assert_sql_allowed(&p, "EXPLAIN SELECT 1").is_err());

        p = Permissions::default();
        p.allow_insert = false;
        assert!(assert_sql_allowed(&p, "INSERT INTO t VALUES (1)").is_err());
        assert!(assert_sql_allowed(&p, "SELECT 1").is_ok());

        p = Permissions::default();
        p.allow_update = false;
        assert!(assert_sql_allowed(&p, "UPDATE t SET a=1").is_err());

        p = Permissions::default();
        p.allow_ddl = false;
        assert!(assert_sql_allowed(&p, "DROP TABLE t").is_err());
        assert!(assert_sql_allowed(&p, "TRUNCATE TABLE t").is_err());
        assert!(assert_sql_allowed(&p, "GRANT SELECT ON t TO u").is_err());
    }

    #[test]
    fn classify_sql_kinds() {
        assert_eq!(classify_sql("SELECT 1").unwrap(), SqlKind::Select);
        assert_eq!(classify_sql("WITH x AS (SELECT 1) SELECT * FROM x").unwrap(), SqlKind::Select);
        assert_eq!(classify_sql("INSERT INTO t VALUES (1)").unwrap(), SqlKind::Insert);
        assert_eq!(classify_sql("UPDATE t SET a=1").unwrap(), SqlKind::Update);
        assert_eq!(classify_sql("DELETE FROM t").unwrap(), SqlKind::Delete);
        assert_eq!(classify_sql("CREATE TABLE t (id INT)").unwrap(), SqlKind::Ddl);
        assert!(classify_sql("").is_err());
        assert!(classify_sql("SELECT 1; DELETE FROM t").is_err());
    }

    #[test]
    fn clickhouse_table_functions_need_ddl() {
        for f in [
            "url", "urlCluster", "file", "fileCluster", "s3", "s3Cluster", "hdfs", "hdfsCluster",
            "remote", "remoteSecure", "cluster", "clusterAllReplicas", "mysql", "postgresql",
            "mongodb", "redis", "jdbc", "odbc", "sqlite", "azureBlobStorage", "gcs", "deltaLake",
            "iceberg", "hudi", "executable", "input",
        ] {
            for q in [format!("SELECT * FROM {f}('x')"), format!("select * from {}  ('x')", f.to_uppercase())] {
                assert_eq!(classify_sql(&q).unwrap(), SqlKind::Ddl, "{q}");
            }
        }
        let mut p = Permissions::default();
        p.allow_ddl = false;
        assert!(assert_sql_allowed(&p, "SELECT * FROM url('http://169.254.169.254/', CSV)").is_err());
        assert!(assert_sql_allowed(&p, "SELECT * FROM system.remote('h')").is_err());
    }

    #[test]
    fn clickhouse_fn_names_no_false_positives() {
        for q in [
            "SELECT file, url, input FROM t",
            "SELECT 'url(1)' , \"file\" FROM t -- s3(1)",
            "SELECT /* redis(1) */ my_url(1), profile(2), t.file FROM t",
            "WITH cluster AS (SELECT 1) SELECT * FROM cluster",
            "SELECT * FROM t WHERE x IN (1,2)",
        ] {
            assert_eq!(classify_sql(q).unwrap(), SqlKind::Select, "{q}");
        }
    }

    #[test]
    fn duckdb_statements_need_ddl() {
        for q in [
            "ATTACH 'a.db'", "DETACH a", "INSTALL httpfs", "LOAD httpfs",
            "EXPORT DATABASE 'd'", "IMPORT DATABASE 'd'", "COPY t TO 'f.csv'", "SET file_search_path='/'",
            "PRAGMA threads=4", "PRAGMA enable_profiling = 'json'",
        ] {
            assert!(matches!(classify_sql(q).unwrap(), SqlKind::Ddl | SqlKind::Other), "{q}");
        }
        assert_eq!(classify_sql("PRAGMA table_info('t')").unwrap(), SqlKind::Select);
        assert_eq!(classify_sql("SELECT * FROM read_csv('a.csv')").unwrap(), SqlKind::Select);
    }

    #[test]
    fn op_permission_matrix() {
        let p = Permissions::default();
        for op in [OpKind::Read, OpKind::Insert, OpKind::Update, OpKind::Delete, OpKind::Ddl] {
            assert!(assert_op_allowed(&p, op).is_ok());
        }
        let mut p = Permissions::default();
        p.allow_delete = false;
        assert!(assert_op_allowed(&p, OpKind::Delete).is_err());
        assert!(assert_op_allowed(&p, OpKind::Update).is_ok());
        p.allow_ddl = false;
        assert!(assert_op_allowed(&p, OpKind::Ddl).unwrap_err().contains("disabled"));
        p.allow_select = false;
        assert!(assert_op_allowed(&p, OpKind::Read).is_err());
    }

    #[test]
    fn is_restricted_flag() {
        assert!(!Permissions::default().is_restricted());
        let mut p = Permissions::default();
        p.allow_delete = false;
        assert!(p.is_restricted());
    }

    #[test]
    fn semicolons_in_literals_and_comments() {
        let mut p = Permissions::default();
        p.allow_update = false;
        p.allow_delete = false;
        p.allow_ddl = false;
        let sql = "INSERT INTO t VALUES ('a;b')";
        assert_eq!(classify_sql(sql).unwrap(), SqlKind::Insert);
        assert_eq!(statement_count(sql), 1);
        assert!(assert_sql_allowed(&p, sql).is_ok());
        assert!(classify_sql("INSERT INTO t VALUES ('it''s;fine'), (\"x;y\")").is_ok());
        assert!(classify_sql("SELECT `a;b` FROM t").is_ok());
        assert!(classify_sql("SELECT /* a;b */ 1;").is_ok());
        assert!(classify_sql("SELECT 1 -- a;b\n").is_ok());
        assert!(classify_sql("SELECT 1; -- trailing; comment").is_ok());
        assert!(classify_sql("SELECT 1; DROP TABLE x").is_err());
        assert!(classify_sql("SELECT 'a;b'; DROP TABLE x").is_err());
        assert!(classify_sql("SELECT 1; SELECT 2").is_err());
        // a `;` after a comment/literal is still a separator
        assert!(classify_sql("SELECT 1 /* c */; DELETE FROM t").is_err());
        // MySQL-style escape must not hide a second statement
        assert!(classify_sql("SELECT '\\''; DROP TABLE x; -- '").is_err());
        // `1--1` is arithmetic on MySQL
        assert!(classify_sql("SELECT 1--1; DROP TABLE x").is_err());
    }

    #[test]
    fn merge_needs_insert_and_update() {
        let sql = "MERGE INTO t AS tgt USING (VALUES (1)) AS s (id) ON tgt.id = s.id \
                   WHEN MATCHED THEN UPDATE SET tgt.id = s.id \
                   WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id);";
        assert_eq!(classify_sql(sql).unwrap(), SqlKind::Merge);
        let mut p = Permissions::default();
        p.allow_ddl = false;
        assert!(assert_sql_allowed(&p, sql).is_ok());
        p.allow_update = false;
        assert!(assert_sql_allowed(&p, sql).is_err());
        p = Permissions::default();
        p.allow_insert = false;
        assert!(assert_sql_allowed(&p, sql).is_err());
    }

    #[test]
    fn upsert_needs_update() {
        let mut p = Permissions::default();
        p.allow_update = false;
        for sql in [
            "INSERT INTO t (id, n) VALUES (1, 'a') ON CONFLICT (id) DO UPDATE SET n = EXCLUDED.n",
            "INSERT INTO t (id, n) VALUES (1, 'a') ON DUPLICATE KEY UPDATE n = VALUES(n)",
            "INSERT INTO t (id, n) VALUES (1, 'a')\nON  DUPLICATE KEY\nUPDATE n = 1",
            "REPLACE INTO t (id, n) VALUES (1, 'a')",
        ] {
            assert!(assert_sql_allowed(&p, sql).is_err(), "{sql}");
            assert!(assert_sql_allowed(&Permissions::default(), sql).is_ok(), "{sql}");
        }
        // plain / DO NOTHING / literal text stay INSERT-only
        assert!(assert_sql_allowed(&p, "INSERT INTO t VALUES (1)").is_ok());
        assert!(assert_sql_allowed(&p, "INSERT INTO t VALUES (1) ON CONFLICT (id) DO NOTHING").is_ok());
        assert!(assert_sql_allowed(&p, "INSERT INTO t VALUES ('do update'), ('on duplicate key update')").is_ok());
        assert!(assert_sql_allowed(&p, "INSERT INTO t VALUES (1) -- do update\n").is_ok());
        // still needs INSERT
        let mut q = Permissions::default();
        q.allow_insert = false;
        assert!(assert_sql_allowed(&q, "INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a=1").is_err());
    }

    #[test]
    fn side_effect_functions_need_ddl() {
        let mut ro = Permissions::default();
        ro.allow_insert = false;
        ro.allow_update = false;
        ro.allow_delete = false;
        ro.allow_ddl = false;
        for f in [
            "pg_terminate_backend(1)", "pg_cancel_backend(1)", "pg_stat_statements_reset()",
            "pg_stat_reset()", "pg_reload_conf()", "pg_rotate_logfile()", "pg_switch_wal()",
            "pg_drop_replication_slot('s')", "pg_create_restore_point('x')", "lo_import('/etc/passwd')",
            "lo_export(1, '/tmp/x')", "pg_read_file('x')", "pg_ls_dir('.')", "dblink_exec('c', 'd')",
            "set_config('a', 'b', false)", "nextval('s')", "setval('s', 1)", "load_file('/x')",
        ] {
            let sql = format!("SELECT {f}");
            assert_eq!(classify_sql(&sql).unwrap(), SqlKind::Ddl, "{sql}");
            assert!(assert_sql_allowed(&ro, &sql).is_err(), "{sql}");
            assert!(assert_sql_allowed(&Permissions::default(), &sql).is_ok(), "{sql}");
        }
        for sql in [
            "SELECT pg_catalog.pg_terminate_backend(1)",
            "select PG_Terminate_Backend (1)",
            "SELECT \"pg_terminate_backend\"(1)",
            "SELECT 1 /* x */, pg_cancel_backend(2)",
            "WITH x AS (SELECT pg_reload_conf()) SELECT * FROM x",
            "SELECT * FROM t INTO OUTFILE '/tmp/x'",
            "SELECT * FROM t INTO  DUMPFILE '/tmp/x'",
        ] {
            assert_eq!(classify_sql(sql).unwrap(), SqlKind::Ddl, "{sql}");
            assert!(assert_sql_allowed(&ro, sql).is_err(), "{sql}");
        }
    }

    #[test]
    fn embedded_writes_classify_as_the_write() {
        for (q, k) in [
            ("WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x", SqlKind::Delete),
            ("with x as (update t set a=1 returning *) select 1", SqlKind::Update),
            ("WITH x AS (INSERT INTO t VALUES (1) RETURNING *) SELECT 1", SqlKind::Insert),
            ("WITH x AS (MERGE INTO t USING s ON 1=1 WHEN MATCHED THEN DELETE RETURNING *) SELECT 1", SqlKind::Merge),
            ("SELECT * FROM t FOR UPDATE", SqlKind::Update),
            ("WITH a AS (SELECT 1) SELECT * FROM t FOR UPDATE", SqlKind::Update),
            ("SELECT * INTO t2 FROM t", SqlKind::Ddl),
            ("SELECT * INTO \"t2\" FROM t", SqlKind::Ddl),
            ("SELECT * INTO #tmp FROM t", SqlKind::Ddl),
            ("SELECT * INTO TEMP t2 FROM t", SqlKind::Ddl),
            ("SELECT * FROM t INTO OUTFILE '/tmp/x'", SqlKind::Ddl),
        ] {
            assert_eq!(classify_sql(q).unwrap(), k, "{q}");
        }
        let ro = Permissions { allow_select: true, allow_insert: false, allow_update: false, allow_delete: false, allow_ddl: false };
        assert!(assert_sql_allowed(&ro, "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d").is_err());
        assert!(assert_sql_allowed(&ro, "SELECT * INTO t2 FROM t").is_err());
    }

    #[test]
    fn embedded_write_words_in_text_stay_select() {
        for q in [
            "SELECT updated_at, \"update\", `delete` FROM t",
            "SELECT 'delete from t', 1 -- update\n",
            "SELECT /* insert */ INSERT('abc', 1, 2, 'x')",
            "SELECT 1 INTO @v",
            "SELECT 1 INTO @a, @b",
            "WITH a AS (SELECT 1) SELECT * FROM a",
            "SELECT replace(name,'a','b') FROM t",
        ] {
            assert_eq!(classify_sql(q).unwrap(), SqlKind::Select, "{q}");
        }
    }

    #[test]
    fn side_effect_names_in_text_are_not_calls() {
        let ro = Permissions { allow_select: true, allow_insert: false, allow_update: false, allow_delete: false, allow_ddl: false };
        for sql in [
            "SELECT 'pg_terminate_backend(1)'",
            "SELECT 1 -- pg_terminate_backend(1)\n",
            "SELECT /* pg_reload_conf() */ 1",
            "SELECT kill_count, nextval_x, my_setval FROM t",
            "SELECT pg_terminate_backend_count FROM t",
            "SELECT 'a INTO OUTFILE b'",
            "SELECT 1",
        ] {
            assert_eq!(classify_sql(sql).unwrap(), SqlKind::Select, "{sql}");
            assert!(assert_sql_allowed(&ro, sql).is_ok(), "{sql}");
        }
    }
}
