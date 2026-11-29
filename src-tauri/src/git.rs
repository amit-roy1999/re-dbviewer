//! Git backend for the scripts panel (plan 07 §3.3).
//! Shells out to the user's `git` binary: never through a shell, always with
//! a literal `--` before user paths, never with credentials of our own.
use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const OUT_CAP: usize = 2 * 1024 * 1024;
const ERR_CAP: usize = 2048;
const LOCAL_TIMEOUT: Duration = Duration::from_secs(15);
const NET_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_MSG: usize = 10 * 1024;
const LIST_CAP: usize = 2000;
const LIST_DEPTH: usize = 4;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    /// Index column of porcelain XY ('.' = unchanged, 'A', 'M', ...); '?' for untracked.
    pub index: char,
    pub worktree: char,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// `.sql` files only.
    pub files: Vec<GitFile>,
    /// Changed files that are not `.sql`.
    pub other_changes: u32,
}

// ---------- validation ----------

fn is_sql(p: &str) -> bool {
    Path::new(p).extension().is_some_and(|e| e.eq_ignore_ascii_case("sql"))
}

/// Relative, no `..`, not option-like, no NUL, `.sql` extension.
fn validate_rel(p: &str) -> Result<(), String> {
    let bad = |m: &str| Err(format!("invalid path: {m}"));
    if p.is_empty() || p.len() > 1024 || p.contains('\0') {
        return bad("empty or too long");
    }
    if p.starts_with('-') {
        return bad("must not start with '-'");
    }
    if p.starts_with('/') || p.starts_with('\\') || Path::new(p).is_absolute() || p.as_bytes().get(1) == Some(&b':') {
        return bad("must be relative");
    }
    if p.split(['/', '\\']).any(|c| c == "..") || Path::new(p).components().any(|c| matches!(c, Component::ParentDir | Component::Prefix(_) | Component::RootDir)) {
        return bad("'..' not allowed");
    }
    if !is_sql(p) {
        return bad("only .sql files");
    }
    Ok(())
}

fn folder_path(folder: &str) -> Result<PathBuf, String> {
    if folder.is_empty() || folder.contains('\0') {
        return Err("invalid folder".into());
    }
    let p = Path::new(folder).canonicalize().map_err(|_| "folder does not exist".to_string())?;
    if !p.is_dir() {
        return Err("not a directory".into());
    }
    Ok(p)
}

// ---------- process runner ----------

fn read_capped<R: Read + Send + 'static>(mut r: R) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = (&mut r).take(OUT_CAP as u64).read_to_end(&mut buf);
        let _ = std::io::copy(&mut r, &mut std::io::sink()); // drain so git never blocks
        buf
    })
}

/// Returns (exit code, stdout, stderr). Err only for spawn failure / timeout.
fn run(folder: &Path, args: &[&str], stdin: Option<&str>, timeout: Duration) -> Result<(i32, String, String), String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(folder)
        .args(["-c", "core.quotepath=off", "-c", "color.ui=never", "-c", "core.fsmonitor=false"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_PAGER", "cat")
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("LC_ALL", "C")
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound { "git not found on PATH".to_string() } else { format!("failed to start git: {e}") }
    })?;
    if let (Some(text), Some(mut si)) = (stdin, child.stdin.take()) {
        let _ = si.write_all(text.as_bytes()); // dropped -> EOF
    }
    let out = read_capped(child.stdout.take().unwrap());
    let err = read_capped(child.stderr.take().unwrap());
    let start = Instant::now();
    let code = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) => break s.code().unwrap_or(-1),
            None if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("git timed out".into());
            }
            None => std::thread::sleep(Duration::from_millis(10)),
        }
    };
    let s = |h: std::thread::JoinHandle<Vec<u8>>| String::from_utf8_lossy(&h.join().unwrap_or_default()).into_owned();
    Ok((code, s(out), s(err)))
}

fn clean_err(stderr: &str, stdout: &str) -> String {
    let m = if stderr.trim().is_empty() { stdout } else { stderr };
    let mut m = crate::diagnostics::sanitize(m.trim());
    if m.len() > ERR_CAP {
        let mut i = ERR_CAP;
        while !m.is_char_boundary(i) { i -= 1; }
        m.truncate(i);
    }
    if m.is_empty() { "git failed".into() } else { m }
}

/// stdout on success, sanitized stderr on failure.
fn git(folder: &Path, args: &[&str], stdin: Option<&str>, timeout: Duration) -> Result<String, String> {
    let (code, out, err) = run(folder, args, stdin, timeout)?;
    if code == 0 { Ok(out) } else { Err(clean_err(&err, &out)) }
}

/// Some(prefix of `folder` inside the work tree, e.g. "sub/") or None if not a repo.
fn repo_prefix(folder: &Path) -> Result<Option<String>, String> {
    let (code, out, _) = run(folder, &["rev-parse", "--is-inside-work-tree", "--show-prefix"], None, LOCAL_TIMEOUT)?;
    let mut l = out.lines();
    if code == 0 && l.next() == Some("true") {
        Ok(Some(l.next().unwrap_or("").to_string()))
    } else {
        Ok(None)
    }
}

fn require_repo(folder: &Path) -> Result<String, String> {
    repo_prefix(folder)?.ok_or_else(|| "not a git repository".to_string())
}

// ---------- operations ----------

fn parse_status(raw: &str, prefix: &str) -> GitStatus {
    let mut st = GitStatus { is_repo: true, ..Default::default() };
    let mut toks = raw.split('\0');
    let mut push = |st: &mut GitStatus, path: &str, x: char, y: char| match path.strip_prefix(prefix) {
        Some(rel) if is_sql(rel) => st.files.push(GitFile { path: rel.to_string(), index: x, worktree: y }),
        _ => st.other_changes += 1,
    };
    while let Some(t) = toks.next() {
        if let Some(h) = t.strip_prefix("# ") {
            if let Some(b) = h.strip_prefix("branch.head ") {
                st.branch = Some(b.to_string());
            } else if let Some(u) = h.strip_prefix("branch.upstream ") {
                st.upstream = Some(u.to_string());
            } else if let Some(ab) = h.strip_prefix("branch.ab ") {
                let mut p = ab.split(' ');
                st.ahead = p.next().and_then(|v| v.trim_start_matches('+').parse().ok()).unwrap_or(0);
                st.behind = p.next().and_then(|v| v.trim_start_matches('-').parse().ok()).unwrap_or(0);
            }
            continue;
        }
        let xy = |t: &str| {
            let mut c = t.chars().skip(2);
            (c.next().unwrap_or('.'), c.next().unwrap_or('.'))
        };
        match t.chars().next() {
            Some('1') => {
                let (x, y) = xy(t);
                if let Some(p) = t.splitn(9, ' ').nth(8) { push(&mut st, p, x, y); }
            }
            Some('2') => {
                let (x, y) = xy(t);
                if let Some(p) = t.splitn(10, ' ').nth(9) { push(&mut st, p, x, y); }
                toks.next(); // original path of the rename
            }
            Some('u') => {
                let (x, y) = xy(t);
                if let Some(p) = t.splitn(11, ' ').nth(10) { push(&mut st, p, x, y); }
            }
            Some('?') => {
                if let Some(p) = t.strip_prefix("? ") { push(&mut st, p, '?', '?'); }
            }
            _ => {}
        }
    }
    st
}

pub fn status(folder: &str) -> Result<GitStatus, String> {
    let f = folder_path(folder)?;
    let Some(prefix) = repo_prefix(&f)? else { return Ok(GitStatus::default()) };
    let out = git(&f, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], None, LOCAL_TIMEOUT)?;
    Ok(parse_status(&out, &prefix))
}

fn walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if out.len() >= LIST_CAP { return; }
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() {
            if depth < LIST_DEPTH && !e.file_name().to_string_lossy().starts_with('.') {
                walk(base, &p, depth + 1, out);
            }
        } else if ft.is_file() && is_sql(&p.to_string_lossy()) {
            if let Ok(r) = p.strip_prefix(base) {
                out.push(r.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

pub fn list_sql(folder: &str) -> Result<Vec<String>, String> {
    let f = folder_path(folder)?;
    let mut v = Vec::new();
    if repo_prefix(&f)?.is_some() {
        let out = git(&f, &["ls-files", "-z", "-c", "-o", "--exclude-standard"], None, LOCAL_TIMEOUT)?;
        v.extend(out.split('\0').filter(|p| !p.is_empty() && is_sql(p)).take(LIST_CAP).map(str::to_string));
    } else {
        walk(&f, &f, 0, &mut v);
    }
    v.sort();
    Ok(v)
}

pub fn diff(folder: &str, path: &str, staged: bool) -> Result<String, String> {
    validate_rel(path)?;
    let f = folder_path(folder)?;
    require_repo(&f)?;
    if !staged {
        let un = git(&f, &["ls-files", "--others", "--exclude-standard", "-z", "--", path], None, LOCAL_TIMEOUT)?;
        if !un.is_empty() {
            // exit 1 just means "differences found"
            let (code, out, err) = run(&f, &["diff", "--no-index", "--no-ext-diff", "--", "/dev/null", path], None, LOCAL_TIMEOUT)?;
            return if code <= 1 { Ok(out) } else { Err(clean_err(&err, &out)) };
        }
    }
    let mut a = vec!["diff", "--no-ext-diff"];
    if staged { a.push("--cached"); }
    a.extend(["--", path]);
    git(&f, &a, None, LOCAL_TIMEOUT)
}

fn validate_paths(paths: &[String]) -> Result<(), String> {
    if paths.is_empty() || paths.len() > 1000 {
        return Err("expected 1..=1000 paths".into());
    }
    paths.iter().try_for_each(|p| validate_rel(p))
}

fn with_paths(folder: &str, head: &[&str], paths: &[String]) -> Result<(), String> {
    validate_paths(paths)?;
    let f = folder_path(folder)?;
    require_repo(&f)?;
    let mut a: Vec<&str> = head.to_vec();
    a.push("--");
    a.extend(paths.iter().map(String::as_str));
    git(&f, &a, None, LOCAL_TIMEOUT).map(|_| ())
}

pub fn stage(folder: &str, paths: &[String]) -> Result<(), String> {
    with_paths(folder, &["add"], paths)
}

pub fn unstage(folder: &str, paths: &[String]) -> Result<(), String> {
    // `restore --staged` fails before the first commit (no HEAD); use rm --cached there.
    let f = folder_path(folder)?;
    if require_repo(&f).is_ok() && run(&f, &["rev-parse", "--verify", "-q", "HEAD"], None, LOCAL_TIMEOUT)?.0 != 0 {
        return with_paths(folder, &["rm", "--cached", "-q"], paths);
    }
    with_paths(folder, &["restore", "--staged"], paths)
}

/// Returns the short sha of the new commit.
pub fn commit(folder: &str, message: &str) -> Result<String, String> {
    let msg = message.trim();
    if msg.is_empty() { return Err("commit message is empty".into()); }
    if msg.len() > MAX_MSG || msg.contains('\0') { return Err("commit message too long or invalid".into()); }
    let f = folder_path(folder)?;
    require_repo(&f)?;
    git(&f, &["commit", "-F", "-"], Some(msg), LOCAL_TIMEOUT)?;
    Ok(git(&f, &["rev-parse", "--short", "HEAD"], None, LOCAL_TIMEOUT)?.trim().to_string())
}

pub fn init(folder: &str) -> Result<(), String> {
    git(&folder_path(folder)?, &["init"], None, LOCAL_TIMEOUT).map(|_| ())
}

pub fn pull(folder: &str) -> Result<String, String> {
    let f = folder_path(folder)?;
    require_repo(&f)?;
    git(&f, &["pull", "--ff-only"], None, NET_TIMEOUT).map(|s| s.trim().to_string())
}

pub fn push(folder: &str) -> Result<String, String> {
    let f = folder_path(folder)?;
    require_repo(&f)?;
    // git reports push progress on stderr; success output is in either stream.
    let (code, out, err) = run(&f, &["push"], None, NET_TIMEOUT)?;
    if code == 0 { Ok(format!("{}{}", out, err).trim().to_string()) } else { Err(clean_err(&err, &out)) }
}

// ---------- Tauri commands (T7 registers these in generate_handler!) ----------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_status(folder: String) -> Result<GitStatus, String> { blocking(move || status(&folder)).await }
#[tauri::command]
pub async fn git_list_sql(folder: String) -> Result<Vec<String>, String> { blocking(move || list_sql(&folder)).await }
#[tauri::command]
pub async fn git_diff(folder: String, path: String, staged: bool) -> Result<String, String> { blocking(move || diff(&folder, &path, staged)).await }
#[tauri::command]
pub async fn git_stage(folder: String, paths: Vec<String>) -> Result<(), String> { blocking(move || stage(&folder, &paths)).await }
#[tauri::command]
pub async fn git_unstage(folder: String, paths: Vec<String>) -> Result<(), String> { blocking(move || unstage(&folder, &paths)).await }
#[tauri::command]
pub async fn git_commit(folder: String, message: String) -> Result<String, String> { blocking(move || commit(&folder, &message)).await }
#[tauri::command]
pub async fn git_init(folder: String) -> Result<(), String> { blocking(move || init(&folder)).await }
#[tauri::command]
pub async fn git_pull(folder: String) -> Result<String, String> { blocking(move || pull(&folder)).await }
#[tauri::command]
pub async fn git_push(folder: String) -> Result<String, String> { blocking(move || push(&folder)).await }

#[cfg(test)]
mod tests {
    use super::*;

    fn have_git() -> bool {
        let ok = Command::new("git").arg("--version").output().is_ok();
        if !ok { eprintln!("git not installed; skipping"); }
        ok
    }

    fn tmp(tag: &str) -> PathBuf {
        for (k, v) in [
            ("GIT_AUTHOR_NAME", "T"), ("GIT_AUTHOR_EMAIL", "t@example.com"),
            ("GIT_COMMITTER_NAME", "T"), ("GIT_COMMITTER_EMAIL", "t@example.com"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"), ("GIT_CONFIG_NOSYSTEM", "1"),
        ] {
            std::env::set_var(k, v);
        }
        let d = std::env::temp_dir().join(format!("redbv-git-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn path_validation() {
        for bad in ["../x.sql", "a/../x.sql", "-rf.sql", "/abs.sql", "C:/x.sql", "x.txt", "", "a\0.sql", "\\x.sql"] {
            assert!(validate_rel(bad).is_err(), "{bad:?}");
        }
        for ok in ["a.sql", "sub/dir/b.SQL", "we ird name.sql"] {
            assert!(validate_rel(ok).is_ok(), "{ok:?}");
        }
    }

    #[test]
    fn parses_porcelain_v2() {
        let raw = "# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 h h reports/daily.sql\0\
1 A. N... 000000 100644 100644 h h sub/new.sql\0\
2 R. N... 100644 100644 100644 h h R100 moved.sql\0old.sql\0\
1 .M N... 100644 100644 100644 h h README.md\0\
? fresh.sql\0? sub/x.sql\0";
        let s = parse_status(raw, "");
        assert_eq!((s.branch.as_deref(), s.upstream.as_deref(), s.ahead, s.behind), (Some("main"), Some("origin/main"), 2, 1));
        let p: Vec<_> = s.files.iter().map(|f| (f.path.as_str(), f.index, f.worktree)).collect();
        assert_eq!(p, vec![("reports/daily.sql", '.', 'M'), ("sub/new.sql", 'A', '.'), ("moved.sql", 'R', '.'), ("fresh.sql", '?', '?'), ("sub/x.sql", '?', '?')]);
        assert_eq!(s.other_changes, 1);
        // folder is a subdirectory of the repo
        let s = parse_status(raw, "sub/");
        assert_eq!(s.files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["new.sql", "x.sql"]);
        assert_eq!(s.other_changes, 4);
    }

    #[test]
    fn full_flow() {
        if !have_git() { return; }
        let d = tmp("flow");
        let f = d.to_str().unwrap();
        assert!(!status(f).unwrap().is_repo);
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("sub/x.sql"), "select 0;\n").unwrap();
        assert_eq!(list_sql(f).unwrap(), vec!["sub/x.sql"]); // non-repo walk
        init(f).unwrap();
        std::fs::write(d.join("a.sql"), "select 1;\n").unwrap();
        std::fs::write(d.join("note.txt"), "x").unwrap();
        let s = status(f).unwrap();
        assert!(s.is_repo);
        assert!(s.files.iter().any(|x| x.path == "a.sql" && x.index == '?'));
        assert!(s.other_changes >= 1);
        assert!(diff(f, "a.sql", false).unwrap().contains("+select 1;"));
        assert_eq!(list_sql(f).unwrap(), vec!["a.sql", "sub/x.sql"]);
        // injection attempts are rejected before git runs
        for bad in ["../x.sql", "-rf.sql", "/abs.sql", "x.txt"] {
            assert!(stage(f, &[bad.to_string()]).is_err());
            assert!(diff(f, bad, false).is_err());
        }
        assert!(commit(f, "   ").is_err());
        stage(f, &["a.sql".into()]).unwrap();
        assert!(status(f).unwrap().files.iter().any(|x| x.path == "a.sql" && x.index == 'A'));
        unstage(f, &["a.sql".into()]).unwrap(); // before first commit
        assert!(status(f).unwrap().files.iter().any(|x| x.path == "a.sql" && x.index == '?'));
        stage(f, &["a.sql".into()]).unwrap();
        assert!(diff(f, "a.sql", true).unwrap().contains("+select 1;"));
        let msg = "it's \"quoted\"\n$(rm -rf ~) `id` ; &&\nline3";
        let sha = commit(f, msg).unwrap();
        assert!(sha.len() >= 4);
        let log = git(&d, &["log", "-1", "--format=%B"], None, LOCAL_TIMEOUT).unwrap();
        assert_eq!(log.trim(), msg);
        // modify tracked -> unstaged diff, then unstage after commit
        std::fs::write(d.join("a.sql"), "select 2;\n").unwrap();
        assert!(diff(f, "a.sql", false).unwrap().contains("+select 2;"));
        stage(f, &["a.sql".into()]).unwrap();
        unstage(f, &["a.sql".into()]).unwrap();
        assert!(status(f).unwrap().files.iter().any(|x| x.path == "a.sql" && x.index == '.' && x.worktree == 'M'));
        // nothing staged -> error, not panic
        assert!(commit(f, "empty").is_err());
        // no remote: pull/push fail cleanly
        assert!(pull(f).is_err());
        assert!(push(f).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn bad_folder() {
        assert!(status("/definitely/not/here").is_err());
        assert!(status("").is_err());
    }
}
