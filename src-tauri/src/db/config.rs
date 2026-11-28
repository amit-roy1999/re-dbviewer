use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionConfig {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub user: Option<String>,
    /// Cleared before persisting when the OS keyring accepts it.
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub ssl_mode: Option<String>,
    /// PEM paths. Postgres uses all three; MySQL uses CA only (mysql_async wants PKCS#12 for client certs).
    #[serde(default)]
    pub ssl_cert: Option<String>,
    #[serde(default)]
    pub ssl_key: Option<String>,
    #[serde(default)]
    pub ssl_ca: Option<String>,
    /// Unix socket path (MySQL socket file, or Postgres socket directory).
    #[serde(default)]
    pub socket_path: Option<String>,
    /// SSH tunnel via system `ssh -L` (key auth only).
    #[serde(default)]
    pub ssh_host: Option<String>,
    #[serde(default)]
    pub ssh_port: Option<u16>,
    #[serde(default)]
    pub ssh_user: Option<String>,
    #[serde(default)]
    pub ssh_key_path: Option<String>,
    /// True when the password lives in the OS keyring (never persisted in config_json).
    #[serde(default)]
    pub password_in_keyring: bool,
    /// True when the password lives in the encrypted app vault (fallback).
    #[serde(default)]
    pub password_in_vault: bool,
    /// Frontend hint: when false on save, clear any stored password. Not persisted meaningfully.
    #[serde(default = "default_store_password")]
    pub store_password: bool,
    /// When true, UI always confirms destructive / write SQL (production-safe).
    #[serde(default)]
    pub safe_mode: bool,
    /// Prefer ssh-agent keys (still BatchMode — agent must already hold the key).
    #[serde(default)]
    pub ssh_use_agent: bool,
    /// MongoDB: database holding the user's credentials (default `admin`).
    #[serde(default)]
    pub auth_source: Option<String>,
    /// MongoDB: replica set name.
    #[serde(default)]
    pub replica_set: Option<String>,
    /// MongoDB: `mongodb+srv://` DNS seed list (Atlas). Incompatible with SSH tunnels.
    #[serde(default)]
    pub srv: bool,
    /// MongoDB / Redis: accept invalid TLS certificates and hostnames.
    #[serde(default)]
    pub tls_allow_invalid: bool,
    /// MongoDB: connect to the single host without replica set discovery.
    #[serde(default)]
    pub direct_connection: bool,
    /// Redis: logical database index.
    #[serde(default)]
    pub db_index: Option<u8>,
    /// SSH auth: "key" | "agent" | "password". None = legacy (`ssh_use_agent` ? agent : key).
    #[serde(default)]
    pub ssh_auth: Option<String>,
    /// SSH password or key passphrase. Secret: cleared before persisting, redacted in Debug.
    #[serde(default)]
    pub ssh_password: Option<String>,
    #[serde(default)]
    pub ssh_password_in_keyring: bool,
    #[serde(default)]
    pub ssh_password_in_vault: bool,
    /// Comma-separated jump hosts ("user@h1:22,h2").
    #[serde(default)]
    pub ssh_jump_hosts: Option<String>,
    /// "accept-new" (default) | "strict".
    #[serde(default)]
    pub ssh_host_key_policy: Option<String>,
    /// PKCS#12 passphrase for the client identity (MySQL). Secret: cleared before persisting, redacted in Debug.
    #[serde(default)]
    pub ssl_key_password: Option<String>,
    #[serde(default)]
    pub ssl_key_password_in_keyring: bool,
    #[serde(default)]
    pub ssl_key_password_in_vault: bool,
    /// "password" | "aws-iam" | "azure-ad" | "gcp-iam". None = password.
    #[serde(default)]
    pub auth_method: Option<String>,
    #[serde(default)]
    pub aws_region: Option<String>,
    #[serde(default)]
    pub aws_profile: Option<String>,
}

fn default_store_password() -> bool {
    true
}

/// Manual Debug: secrets (password, ssh password, key passphrase) are never printed.
impl std::fmt::Debug for ConnectionConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        fn red(v: &Option<String>) -> &'static str {
            if v.as_deref().is_some_and(|s| !s.is_empty()) { "<redacted>" } else { "<none>" }
        }
        f.debug_struct("ConnectionConfig")
            .field("path", &self.path)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("password", &red(&self.password))
            .field("database", &self.database)
            .field("ssl_mode", &self.ssl_mode)
            .field("ssl_cert", &self.ssl_cert)
            .field("ssl_key", &self.ssl_key)
            .field("ssl_ca", &self.ssl_ca)
            .field("socket_path", &self.socket_path)
            .field("ssh_host", &self.ssh_host)
            .field("ssh_port", &self.ssh_port)
            .field("ssh_user", &self.ssh_user)
            .field("ssh_key_path", &self.ssh_key_path)
            .field("password_in_keyring", &self.password_in_keyring)
            .field("password_in_vault", &self.password_in_vault)
            .field("store_password", &self.store_password)
            .field("safe_mode", &self.safe_mode)
            .field("ssh_use_agent", &self.ssh_use_agent)
            .field("auth_source", &self.auth_source)
            .field("replica_set", &self.replica_set)
            .field("srv", &self.srv)
            .field("tls_allow_invalid", &self.tls_allow_invalid)
            .field("direct_connection", &self.direct_connection)
            .field("db_index", &self.db_index)
            .field("ssh_auth", &self.ssh_auth)
            .field("ssh_password", &red(&self.ssh_password))
            .field("ssh_password_in_keyring", &self.ssh_password_in_keyring)
            .field("ssh_password_in_vault", &self.ssh_password_in_vault)
            .field("ssh_jump_hosts", &self.ssh_jump_hosts)
            .field("ssh_host_key_policy", &self.ssh_host_key_policy)
            .field("ssl_key_password", &red(&self.ssl_key_password))
            .field("ssl_key_password_in_keyring", &self.ssl_key_password_in_keyring)
            .field("ssl_key_password_in_vault", &self.ssl_key_password_in_vault)
            .field("auth_method", &self.auth_method)
            .field("aws_region", &self.aws_region)
            .field("aws_profile", &self.aws_profile)
            .finish()
    }
}

impl ConnectionConfig {
    pub fn sqlite_path(path: impl Into<String>) -> Self {
        Self {
            path: Some(path.into()),
            ..Default::default()
        }
    }

    pub fn ssl_enabled(&self) -> bool {
        !matches!(
            self.ssl_mode.as_deref().map(str::to_ascii_lowercase).as_deref(),
            None | Some("") | Some("disable") | Some("false")
        )
    }

    fn nonempty(v: &Option<String>) -> Option<&str> {
        v.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    pub fn ssl_ca_path(&self) -> Option<&str> {
        Self::nonempty(&self.ssl_ca)
    }
    pub fn ssl_cert_path(&self) -> Option<&str> {
        Self::nonempty(&self.ssl_cert)
    }
    pub fn ssl_key_path(&self) -> Option<&str> {
        Self::nonempty(&self.ssl_key)
    }
    pub fn socket(&self) -> Option<&str> {
        Self::nonempty(&self.socket_path)
    }
    pub fn ssh_host_opt(&self) -> Option<&str> {
        Self::nonempty(&self.ssh_host)
    }

    pub fn path_or_err(&self) -> Result<&str, String> {
        self.path
            .as_deref()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| "SQLite path is required".into())
    }

    pub fn host_or<'a>(&'a self, default: &'a str) -> &'a str {
        self.host.as_deref().filter(|h| !h.is_empty()).unwrap_or(default)
    }

    pub fn user_or<'a>(&'a self, default: &'a str) -> &'a str {
        self.user.as_deref().unwrap_or(default)
    }

    pub fn password_or<'a>(&'a self) -> &'a str {
        self.password.as_deref().unwrap_or("")
    }

    pub fn database_or<'a>(&'a self, default: &'a str) -> &'a str {
        self.database.as_deref().filter(|d| !d.is_empty()).unwrap_or(default)
    }

    pub fn auth_source_opt(&self) -> Option<&str> {
        Self::nonempty(&self.auth_source)
    }

    pub fn replica_set_opt(&self) -> Option<&str> {
        Self::nonempty(&self.replica_set)
    }

    /// Effective SSH auth: "key" | "agent" | "password". Unknown/absent falls back to legacy.
    pub fn ssh_auth_mode(&self) -> &'static str {
        match self.ssh_auth.as_deref().map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("key") => "key",
            Some("agent") => "agent",
            Some("password") => "password",
            _ => {
                if self.ssh_use_agent { "agent" } else { "key" }
            }
        }
    }

    /// SSH password / key passphrase (not trimmed; empty = none).
    pub fn ssh_password_opt(&self) -> Option<&str> {
        self.ssh_password.as_deref().filter(|s| !s.is_empty())
    }

    pub fn ssh_jump_hosts_opt(&self) -> Option<&str> {
        Self::nonempty(&self.ssh_jump_hosts)
    }

    /// True only for policy "strict"; anything else is accept-new.
    pub fn ssh_strict_host_key(&self) -> bool {
        self.ssh_host_key_policy
            .as_deref()
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("strict"))
    }

    /// PKCS#12 passphrase (not trimmed; empty = none).
    pub fn ssl_key_password_opt(&self) -> Option<&str> {
        self.ssl_key_password.as_deref().filter(|s| !s.is_empty())
    }

    /// Effective auth method; absent/unknown = "password".
    pub fn auth_method_or_default(&self) -> &'static str {
        match self.auth_method.as_deref().map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("aws-iam") => "aws-iam",
            Some("azure-ad") => "azure-ad",
            Some("gcp-iam") => "gcp-iam",
            _ => "password",
        }
    }

    /// True when a cloud CLI token replaces the password.
    pub fn uses_cloud_auth(&self) -> bool {
        self.auth_method_or_default() != "password"
    }

    pub fn aws_region_opt(&self) -> Option<&str> {
        Self::nonempty(&self.aws_region)
    }

    pub fn aws_profile_opt(&self) -> Option<&str> {
        Self::nonempty(&self.aws_profile)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn database_or_and_defaults() {
        let empty = ConnectionConfig::default();
        assert_eq!(empty.database_or("postgres"), "postgres");
        assert_eq!(empty.host_or("127.0.0.1"), "127.0.0.1");
        assert_eq!(empty.user_or("root"), "root");
        assert_eq!(empty.password_or(), "");

        let cfg = ConnectionConfig {
            database: Some("app".into()),
            host: Some("db.local".into()),
            user: Some("u".into()),
            password: Some("p".into()),
            ..Default::default()
        };
        assert_eq!(cfg.database_or("postgres"), "app");
        assert_eq!(cfg.host_or("127.0.0.1"), "db.local");
        assert_eq!(cfg.user_or("root"), "u");
        assert_eq!(cfg.password_or(), "p");

        let blank_db = ConnectionConfig {
            database: Some("".into()),
            ..Default::default()
        };
        assert_eq!(blank_db.database_or("main"), "main");
    }

    #[test]
    fn sqlite_path_and_ssl() {
        let cfg = ConnectionConfig::sqlite_path("/tmp/a.db");
        assert_eq!(cfg.path_or_err().unwrap(), "/tmp/a.db");
        assert!(!cfg.ssl_enabled());

        let ssl = ConnectionConfig {
            ssl_mode: Some("require".into()),
            ssl_ca: Some(" /ca.pem ".into()),
            ..Default::default()
        };
        assert!(ssl.ssl_enabled());
        assert_eq!(ssl.ssl_ca_path(), Some("/ca.pem"));

        let disabled = ConnectionConfig {
            ssl_mode: Some("disable".into()),
            ..Default::default()
        };
        assert!(!disabled.ssl_enabled());
    }

    #[test]
    fn serde_round_trip() {
        let cfg = ConnectionConfig {
            host: Some("localhost".into()),
            port: Some(5432),
            database: Some("db".into()),
            ..Default::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: ConnectionConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(back.host.as_deref(), Some("localhost"));
        assert_eq!(back.port, Some(5432));
        assert_eq!(back.database_or(""), "db");
    }

    #[test]
    fn password_storage_flags_serde_camel_case() {
        let cfg = ConnectionConfig {
            password_in_keyring: true,
            password_in_vault: false,
            store_password: false,
            ..Default::default()
        };
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"passwordInKeyring\":true"));
        assert!(json.contains("\"passwordInVault\":false"));
        assert!(json.contains("\"storePassword\":false"));
        let back: ConnectionConfig = serde_json::from_str(&json).unwrap();
        assert!(back.password_in_keyring);
        assert!(!back.password_in_vault);
        assert!(!back.store_password);

        let legacy: ConnectionConfig = serde_json::from_str(r#"{"host":"h"}"#).unwrap();
        assert!(!legacy.password_in_keyring);
        assert!(!legacy.password_in_vault);
        assert!(legacy.store_password); // default true
        assert!(!legacy.srv);
        assert!(legacy.auth_source_opt().is_none());
    }

    #[test]
    fn pre_plan08_json_deserializes_with_defaults() {
        let old = r#"{"host":"h","port":22,"user":"u","password":null,"sshHost":"b","sshKeyPath":"/k","sshUseAgent":true,"passwordInKeyring":true,"storePassword":true,"safeMode":false}"#;
        let c: ConnectionConfig = serde_json::from_str(old).unwrap();
        assert!(c.ssh_auth.is_none() && c.ssh_password.is_none() && c.ssl_key_password.is_none());
        assert!(!c.ssh_password_in_keyring && !c.ssh_password_in_vault);
        assert!(!c.ssl_key_password_in_keyring && !c.ssl_key_password_in_vault);
        assert!(c.ssh_jump_hosts_opt().is_none() && !c.ssh_strict_host_key());
        assert_eq!(c.auth_method_or_default(), "password");
        assert!(!c.uses_cloud_auth());
        assert!(c.aws_region_opt().is_none() && c.aws_profile_opt().is_none());
        assert_eq!(c.ssh_auth_mode(), "agent"); // legacy flag
        let c2: ConnectionConfig = serde_json::from_str(r#"{"sshKeyPath":"/k"}"#).unwrap();
        assert_eq!(c2.ssh_auth_mode(), "key");
    }

    #[test]
    fn plan08_fields_round_trip_camel_case() {
        let json = r#"{"sshAuth":"password","sshPassword":"sp","sshPasswordInKeyring":true,"sshPasswordInVault":true,"sshJumpHosts":" u@j:22,k ","sshHostKeyPolicy":"strict","sslKeyPassword":"kp","sslKeyPasswordInKeyring":true,"sslKeyPasswordInVault":true,"authMethod":"aws-iam","awsRegion":"eu-west-1","awsProfile":"dev"}"#;
        let c: ConnectionConfig = serde_json::from_str(json).unwrap();
        assert_eq!(c.ssh_auth_mode(), "password");
        assert_eq!(c.ssh_password_opt(), Some("sp"));
        assert!(c.ssh_password_in_keyring && c.ssh_password_in_vault);
        assert_eq!(c.ssh_jump_hosts_opt(), Some("u@j:22,k"));
        assert!(c.ssh_strict_host_key());
        assert_eq!(c.ssl_key_password_opt(), Some("kp"));
        assert!(c.ssl_key_password_in_keyring && c.ssl_key_password_in_vault);
        assert_eq!(c.auth_method_or_default(), "aws-iam");
        assert!(c.uses_cloud_auth());
        assert_eq!(c.aws_region_opt(), Some("eu-west-1"));
        assert_eq!(c.aws_profile_opt(), Some("dev"));

        let out = serde_json::to_string(&c).unwrap();
        for k in [
            "\"sshAuth\"", "\"sshPassword\"", "\"sshPasswordInKeyring\"", "\"sshPasswordInVault\"",
            "\"sshJumpHosts\"", "\"sshHostKeyPolicy\"", "\"sslKeyPassword\"",
            "\"sslKeyPasswordInKeyring\"", "\"sslKeyPasswordInVault\"", "\"authMethod\"",
            "\"awsRegion\"", "\"awsProfile\"",
        ] {
            assert!(out.contains(k), "missing {k}");
        }
        let back: ConnectionConfig = serde_json::from_str(&out).unwrap();
        assert_eq!(back.ssh_password_opt(), Some("sp"));
        assert_eq!(back.aws_profile_opt(), Some("dev"));
    }

    #[test]
    fn ssh_auth_accessor_precedence_and_unknowns() {
        let mut c = ConnectionConfig { ssh_use_agent: true, ..Default::default() };
        assert_eq!(c.ssh_auth_mode(), "agent");
        c.ssh_auth = Some("key".into());
        assert_eq!(c.ssh_auth_mode(), "key"); // explicit wins over legacy flag
        c.ssh_auth = Some("bogus".into());
        assert_eq!(c.ssh_auth_mode(), "agent");
        c.ssh_host_key_policy = Some("accept-new".into());
        assert!(!c.ssh_strict_host_key());
        c.ssh_password = Some(String::new());
        assert!(c.ssh_password_opt().is_none());
        c.auth_method = Some("nope".into());
        assert_eq!(c.auth_method_or_default(), "password");
    }

    #[test]
    fn debug_redacts_secrets() {
        let c = ConnectionConfig {
            password: Some("dbpw-SECRET".into()),
            ssh_password: Some("sshpw-SECRET".into()),
            ssl_key_password: Some("p12pw-SECRET".into()),
            host: Some("h".into()),
            ..Default::default()
        };
        let d = format!("{c:?} {c:#?}");
        assert!(!d.contains("SECRET"), "{d}");
        assert!(d.contains("<redacted>") && d.contains("\"h\""));
    }

    #[test]
    fn nosql_fields_serde_camel_case() {
        let json = r#"{"host":"h","authSource":"admin","replicaSet":"rs0","srv":true,"tlsAllowInvalid":true,"directConnection":true,"dbIndex":3}"#;
        let cfg: ConnectionConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.auth_source_opt(), Some("admin"));
        assert_eq!(cfg.replica_set_opt(), Some("rs0"));
        assert!(cfg.srv && cfg.tls_allow_invalid && cfg.direct_connection);
        assert_eq!(cfg.db_index, Some(3));
    }
}
