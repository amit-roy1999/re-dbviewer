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
    // reject multi-statement for permission clarity
    if !compound
        && (trimmed.matches(';').count() > 1
            || (trimmed.matches(';').count() == 1 && !trimmed.trim_end().ends_with(';')))
    {
        // allow single trailing semicolon; block extra statements
        let without_trail = trimmed.trim_end().trim_end_matches(';');
        if without_trail.contains(';') {
            return Err("multiple statements are not allowed".into());
        }
    }

    let first = first_keyword(trimmed)?;
    Ok(match first.as_str() {
        "select" | "with" | "values" | "show" | "describe" | "desc" | "explain" | "pragma" => {
            SqlKind::Select
        }
        "insert" | "replace" => SqlKind::Insert,
        "update" => SqlKind::Update,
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
}
