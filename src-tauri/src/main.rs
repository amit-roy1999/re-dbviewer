// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Answer for an ssh askpass prompt, or None to refuse (OTP / host-key prompts must fail fast
/// instead of receiving the SSH password).
fn askpass_reply(prompt: &str, secret: &str) -> Option<String> {
    let p = prompt.to_ascii_lowercase();
    const REFUSE: [&str; 6] = [
        "verification code",
        "otp",
        "token",
        "yes/no",
        "one-time",
        "fingerprint",
    ];
    if secret.is_empty() || REFUSE.iter().any(|w| p.contains(w)) {
        return None;
    }
    Some(secret.to_string())
}

fn main() {
    // ssh re-invokes this binary as SSH_ASKPASS (see db/tunnel.rs). The secret is only ever in
    // the env of the ssh child; it is printed to stdout for ssh and never logged.
    if std::env::var("REDBV_ASKPASS").as_deref() == Ok("1") {
        let reply = std::env::args().nth(1).and_then(|prompt| {
            let secret = std::env::var("REDBV_SSH_SECRET").ok()?;
            askpass_reply(&prompt, &secret)
        });
        match reply {
            Some(r) => {
                println!("{r}");
                std::process::exit(0);
            }
            None => std::process::exit(1),
        }
    }
    if std::env::args().nth(1).as_deref() == Some("--mcp-stdio") {
        std::process::exit(re_dbviewer_lib::mcp_stdio_main());
    }
    re_dbviewer_lib::run()
}

#[cfg(test)]
mod tests {
    use super::askpass_reply;

    #[test]
    fn answers_password_prompts() {
        assert_eq!(
            askpass_reply("dev@host's password: ", "s3cret").as_deref(),
            Some("s3cret")
        );
        assert_eq!(
            askpass_reply("Enter passphrase for key '/home/u/.ssh/id_ed25519': ", "pp").as_deref(),
            Some("pp")
        );
    }

    #[test]
    fn refuses_otp_and_hostkey_prompts() {
        assert_eq!(askpass_reply("Verification code: ", "s3cret"), None);
        assert_eq!(askpass_reply("Enter OTP: ", "s3cret"), None);
        assert_eq!(
            askpass_reply("Are you sure you want to continue connecting (yes/no/[fingerprint])? ", "s3cret"),
            None
        );
        assert_eq!(askpass_reply("password: ", ""), None);
    }
}
