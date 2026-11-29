#[cfg(feature = "engine-duckdb")]
pub mod duckdb;
pub mod clickhouse;
pub mod mssql;
pub mod mysql;
pub mod postgres;
pub mod sqlite;
pub mod mongo;
pub mod mongo_gridfs;
pub mod mongo_watch;
pub mod redis;

/// Binary cell text: `\x<lowercase hex>` up to 64 KiB, else `<blob N bytes>`.
pub(crate) fn blob_to_text(bytes: &[u8]) -> String {
    use std::fmt::Write;
    if bytes.len() > 65536 {
        return format!("<blob {} bytes>", bytes.len());
    }
    let mut s = String::with_capacity(2 + bytes.len() * 2);
    s.push_str("\\x");
    for b in bytes {
        let _ = write!(s, "{b:02x}");
    }
    s
}

#[cfg(test)]
mod blob_tests {
    use super::blob_to_text;

    #[test]
    fn empty_and_small() {
        assert_eq!(blob_to_text(&[]), "\\x");
        assert_eq!(blob_to_text(&[0, 0xab, 0xff]), "\\x00abff");
    }

    #[test]
    fn size_limit() {
        let t = blob_to_text(&vec![1u8; 65536]);
        assert_eq!(t.len(), 2 + 65536 * 2);
        assert_eq!(blob_to_text(&vec![1u8; 65537]), "<blob 65537 bytes>");
    }

    #[test]
    fn all_byte_values() {
        let all: Vec<u8> = (0..=255).collect();
        let t = blob_to_text(&all);
        assert!(t.starts_with("\\x000102") && t.ends_with("fdfeff"));
        assert_eq!(t.len(), 2 + 512);
    }
}
