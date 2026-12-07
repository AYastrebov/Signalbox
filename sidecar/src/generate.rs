//! Keys and IDs for the forms: shoes' own generators (a fixed argument list, no
//! shell, parsed strictly) and the ones the hub makes itself (WireGuard
//! keypairs, AmneziaWG parameters, Reality short ids and the public key of a stored Reality or
//! WireGuard private key, for which shoes has no command).
//!
//! Output of shoes that does not parse, or a failed run, is reported with
//! key-like text scrubbed ([`scrub_output`]): a generator's output is exactly
//! where a private key sits, and a key must never reach an error message.

use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Serialize;
use tokio::process::Command;

use crate::accounts::random_bytes;
use crate::amnezia::{AmneziaParams, AmneziaVersion};

/// The cap on one run of a shoes generator.
pub const GENERATE_TIMEOUT: Duration = Duration::from_secs(5);

/// The Shadowsocks 2022 ciphers `shoes generate-shadowsocks-2022-password`
/// accepts at v0.3.7 (`chacha20-ietf-poly1305` is an alias of the chacha one).
pub const SS2022_CIPHERS: &[&str] = &[
    "2022-blake3-aes-128-gcm",
    "2022-blake3-aes-256-gcm",
    "2022-blake3-chacha20-poly1305",
    "2022-blake3-chacha20-ietf-poly1305",
];

const MAX_AUTH: usize = 8;

/// What a generator made, serialized as the variant's fields (snake_case).
#[derive(Debug, Clone, PartialEq, Serialize, utoipa::ToSchema)]
#[serde(untagged)]
pub enum Generated {
    RealityKeypair {
        private_key: String,
        public_key: String,
    },
    /// Only the public half: the private key is never echoed back.
    RealityPublicKey {
        public_key: String,
    },
    /// `private_key` is shoes' `mldsa65_seed`, `public_key` its `mldsa65_verify`.
    MlDsa65Keypair {
        private_key: String,
        public_key: String,
    },
    Password {
        password: String,
    },
    Uuid {
        uuid: String,
    },
    VlessEncryption {
        decryption: String,
        encryption: String,
    },
    WireguardKeypair {
        private_key: String,
        public_key: String,
    },
    /// Only the public half: the private key is never echoed back.
    WireguardPublicKey {
        public_key: String,
    },
    ShortId {
        short_id: String,
    },
    /// A whole `amnezia` block (shoes' key names).
    Amnezia {
        amnezia: AmneziaParams,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum GenerateRequest {
    RealityKeypair,
    /// The public key of a Reality private key, derived in-process.
    RealityPublicKey {
        private_key: String,
    },
    MlDsa65Keypair,
    Ss2022Password {
        cipher: String,
    },
    Uuid,
    VlessEncryption {
        auth: Vec<String>,
        mode: String,
        rtt: String,
        lifetime: String,
    },
    WireguardKeypair,
    /// The public key of a WireGuard private key, derived in-process.
    WireguardPublicKey {
        private_key: String,
    },
    ShortId,
    /// AmneziaWG parameters, made in-process.
    AmneziaParams {
        version: String,
    },
}

#[derive(Debug)]
pub enum GenerateError {
    /// The arguments are wrong (422).
    Invalid(String),
    /// shoes failed, printed something unexpected or could not be run (502).
    /// The text has key-like material scrubbed.
    Shoes(String),
    /// shoes did not answer in time (502).
    Timeout,
}

/// Runs a generator with the default cap.
pub async fn generate(shoes_bin: &Path, req: GenerateRequest) -> Result<Generated, GenerateError> {
    generate_with(shoes_bin, req, GENERATE_TIMEOUT).await
}

pub async fn generate_with(
    shoes_bin: &Path,
    req: GenerateRequest,
    timeout: Duration,
) -> Result<Generated, GenerateError> {
    match req {
        GenerateRequest::WireguardKeypair => Ok(wireguard_keypair()),
        GenerateRequest::WireguardPublicKey { private_key } => wireguard_public_key(&private_key),
        GenerateRequest::ShortId => Ok(Generated::ShortId {
            short_id: hex::encode(random_bytes(8)),
        }),
        GenerateRequest::AmneziaParams { version } => {
            let Some(version) = AmneziaVersion::parse(&version) else {
                return Err(GenerateError::Invalid("version must be 2.0 or 3.1".into()));
            };
            Ok(Generated::Amnezia {
                amnezia: crate::amnezia::generate(version),
            })
        }
        GenerateRequest::RealityKeypair => {
            let out = run(shoes_bin, &["generate-reality-keypair"], timeout).await?;
            parse_reality(&out)
        }
        GenerateRequest::RealityPublicKey { private_key } => reality_public_key(&private_key),
        GenerateRequest::MlDsa65Keypair => {
            let out = run(shoes_bin, &["generate-reality-mldsa65-keypair"], timeout).await?;
            parse_mldsa65(&out)
        }
        GenerateRequest::Ss2022Password { cipher } => {
            if !SS2022_CIPHERS.contains(&cipher.as_str()) {
                return Err(GenerateError::Invalid(format!(
                    "cipher must be one of {}",
                    SS2022_CIPHERS.join(", ")
                )));
            }
            let out = run(
                shoes_bin,
                &["generate-shadowsocks-2022-password", &cipher],
                timeout,
            )
            .await?;
            parse_ss2022(&out, &cipher)
        }
        GenerateRequest::Uuid => {
            let out = run(shoes_bin, &["generate-vless-user-id"], timeout).await?;
            parse_uuid(&out)
        }
        GenerateRequest::VlessEncryption {
            auth,
            mode,
            rtt,
            lifetime,
        } => {
            check_vless_encryption(&auth, &mode, &rtt, &lifetime)?;
            let mut args = vec!["generate-vless-encryption".to_string()];
            for a in &auth {
                args.extend(["--auth".to_string(), a.clone()]);
            }
            args.extend([
                "--mode".to_string(),
                mode,
                "--rtt".to_string(),
                rtt,
                "--lifetime".to_string(),
                lifetime,
            ]);
            let args: Vec<&str> = args.iter().map(String::as_str).collect();
            let out = run(shoes_bin, &args, timeout).await?;
            parse_vless_encryption(&out)
        }
    }
}

/// X25519 base-point multiplication, as `shoes generate-reality-keypair` does
/// (`compute_public_key`, src/reality/reality_config.rs:113-131 at v0.3.7);
/// both keys are base64url without padding. The error never echoes the input.
fn reality_public_key(private_key: &str) -> Result<Generated, GenerateError> {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let raw = URL_SAFE_NO_PAD
        .decode(private_key)
        .ok()
        .and_then(|v| <[u8; 32]>::try_from(v).ok())
        .ok_or_else(|| {
            GenerateError::Invalid(
                "private_key must be 32 bytes as base64url without padding (43 characters)".into(),
            )
        })?;
    let secret = x25519_dalek::StaticSecret::from(raw);
    let public = x25519_dalek::PublicKey::from(&secret);
    Ok(Generated::RealityPublicKey {
        public_key: URL_SAFE_NO_PAD.encode(public.as_bytes()),
    })
}

/// The public key of a Reality private key, for callers that only need the
/// string (the share-link builder); `None` when the key isn't one.
pub fn reality_public(private_key: &str) -> Option<String> {
    match reality_public_key(private_key) {
        Ok(Generated::RealityPublicKey { public_key }) => Some(public_key),
        _ => None,
    }
}

/// The public key of a WireGuard private key, for callers that only need the
/// string; `None` when the key isn't one.
pub fn wireguard_public(private_key: &str) -> Option<String> {
    match wireguard_public_key(private_key) {
        Ok(Generated::WireguardPublicKey { public_key }) => Some(public_key),
        _ => None,
    }
}

/// The public key of a WireGuard private key (standard base64 of 32 bytes, as
/// `wg pubkey` reads it). The error never echoes the input.
fn wireguard_public_key(private_key: &str) -> Result<Generated, GenerateError> {
    let raw = STANDARD
        .decode(private_key.trim())
        .ok()
        .and_then(|v| <[u8; 32]>::try_from(v).ok())
        .ok_or_else(|| {
            GenerateError::Invalid("private_key must be 32 bytes as base64 (44 characters)".into())
        })?;
    let secret = x25519_dalek::StaticSecret::from(raw);
    let public = x25519_dalek::PublicKey::from(&secret);
    Ok(Generated::WireguardPublicKey {
        public_key: STANDARD.encode(public.as_bytes()),
    })
}

fn wireguard_keypair() -> Generated {
    let (private_key, public_key) = wireguard_pair();
    Generated::WireguardKeypair {
        private_key,
        public_key,
    }
}

/// A new private key and its public key.
pub fn wireguard_pair() -> (String, String) {
    let mut raw = [0u8; 32];
    raw.copy_from_slice(&random_bytes(32));
    wireguard_from_bytes(raw)
}

/// The keypair for 32 random bytes. The private key is clamped as `wg genkey`
/// does (RFC 7748 §5), so it is canonical and not just equivalent.
fn wireguard_from_bytes(mut raw: [u8; 32]) -> (String, String) {
    raw[0] &= 248;
    raw[31] = (raw[31] & 127) | 64;
    let secret = x25519_dalek::StaticSecret::from(raw);
    let public = x25519_dalek::PublicKey::from(&secret);
    (
        STANDARD.encode(secret.to_bytes()),
        STANDARD.encode(public.as_bytes()),
    )
}

/// shoes' rules for `generate-vless-encryption` at v0.3.7 (`src/vless/encryption/generator.rs`).
fn check_vless_encryption(
    auth: &[String],
    mode: &str,
    rtt: &str,
    lifetime: &str,
) -> Result<(), GenerateError> {
    let bad = |m: &str| Err(GenerateError::Invalid(m.to_string()));
    if auth.len() > MAX_AUTH {
        return bad("at most 8 auth methods");
    }
    if auth.iter().any(|a| a != "x25519" && a != "mlkem768") {
        return bad("auth must be x25519 or mlkem768");
    }
    if !["native", "xorpub", "random"].contains(&mode) {
        return bad("mode must be native, xorpub or random");
    }
    if !["0rtt", "1rtt"].contains(&rtt) {
        return bad("rtt must be 0rtt or 1rtt");
    }
    let Some(max) = lifetime_max(lifetime) else {
        return bad("lifetime must be seconds (600s) or a range (300-600s), at most 65535");
    };
    if (rtt == "0rtt") != (max != 0) {
        return bad("use 1rtt with a lifetime of 0s, or 0rtt with a positive lifetime");
    }
    Ok(())
}

/// The largest lifetime in `600s`, `600` or `300-600s`; `None` if malformed.
fn lifetime_max(s: &str) -> Option<u16> {
    let s = s.strip_suffix('s').unwrap_or(s);
    let num = |n: &str| -> Option<u16> {
        if n.is_empty() || n.len() > 5 || !n.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        n.parse().ok()
    };
    match s.split_once('-') {
        Some((a, b)) => {
            let (a, b) = (num(a)?, num(b)?);
            (a <= b).then_some(b)
        }
        None => num(s),
    }
}

async fn run(shoes_bin: &Path, args: &[&str], timeout: Duration) -> Result<String, GenerateError> {
    let child = Command::new(shoes_bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| GenerateError::Shoes(format!("could not run {}: {e}", shoes_bin.display())))?;
    // Dropping the future on timeout drops the child, which kills it.
    let out = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Err(_) => return Err(GenerateError::Timeout),
        Ok(Err(e)) => return Err(GenerateError::Shoes(format!("waiting for shoes: {e}"))),
        Ok(Ok(out)) => out,
    };
    if !out.status.success() {
        let mut text = String::from_utf8_lossy(&out.stderr).into_owned();
        if text.trim().is_empty() {
            text = String::from_utf8_lossy(&out.stdout).into_owned();
        }
        if text.trim().is_empty() {
            text = format!("shoes failed ({})", out.status);
        }
        return Err(GenerateError::Shoes(scrub_output(&text)));
    }
    String::from_utf8(out.stdout)
        .map_err(|_| GenerateError::Shoes("shoes printed text that is not UTF-8".into()))
}

/// Text from shoes for an error message, with anything shaped like key
/// material (a run of 20 or more base64/UUID characters) replaced, and cut
/// short. Keys, passwords and UUIDs are such runs; words, messages and the
/// dashed separator lines (runs of `-` only) aren't.
pub fn scrub_output(text: &str) -> String {
    const MASK: &str = "••••••";
    let key_char = |c: char| c.is_ascii_alphanumeric() || "_-+/=".contains(c);
    let mut out = String::new();
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.chars().count() >= 20 && !run.bytes().all(|b| b == b'-') {
            out.push_str(MASK);
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in text.trim().chars() {
        if key_char(c) {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    if out.chars().count() > 400 {
        out = out.chars().take(400).collect::<String>() + "…";
    }
    out
}

fn unparsable(out: &str) -> GenerateError {
    GenerateError::Shoes(format!(
        "unexpected output from shoes: {}",
        scrub_output(out)
    ))
}

/// Reads `label: value` lines, ignoring blank and dashed separator lines.
/// Every other line must carry one of `labels`, each exactly once, with a
/// non-empty value of `ok` characters; the values come back in label order.
fn fields(out: &str, labels: &[&str], ok: fn(&str) -> bool) -> Result<Vec<String>, GenerateError> {
    let mut found: Vec<Option<String>> = vec![None; labels.len()];
    for line in out.lines().map(str::trim) {
        if line.is_empty() || line.bytes().all(|b| b == b'-') {
            continue;
        }
        let hit = labels
            .iter()
            .position(|l| line.strip_prefix(l).is_some_and(|r| r.starts_with(": ")));
        let Some(i) = hit else {
            return Err(unparsable(out));
        };
        let value = line[labels[i].len() + 2..].trim();
        if found[i].is_some() || value.is_empty() || !ok(value) {
            return Err(unparsable(out));
        }
        found[i] = Some(value.to_string());
    }
    found
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| unparsable(out))
}

fn is_b64url(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_b64std(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
}

/// `s` is unpadded base64url for exactly `len` bytes.
fn b64url_len(s: &str, len: usize) -> bool {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    URL_SAFE_NO_PAD.decode(s).is_ok_and(|v| v.len() == len)
}

fn is_token(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_graphic())
}

fn parse_reality(out: &str) -> Result<Generated, GenerateError> {
    let mut v = fields(
        out,
        &["REALITY private key", "REALITY public key"],
        is_b64url,
    )?
    .into_iter();
    let (private_key, public_key) = (v.next().unwrap_or_default(), v.next().unwrap_or_default());
    if !b64url_len(&private_key, 32) || !b64url_len(&public_key, 32) {
        return Err(unparsable(out));
    }
    Ok(Generated::RealityKeypair {
        private_key,
        public_key,
    })
}

fn parse_mldsa65(out: &str) -> Result<Generated, GenerateError> {
    let mut v = fields(out, &["mldsa65_seed", "mldsa65_verify"], is_b64url)?.into_iter();
    let (private_key, public_key) = (v.next().unwrap_or_default(), v.next().unwrap_or_default());
    // A 32-byte seed and a 1952-byte verification key (`VERIFY_KEY_LEN` in shoes v0.3.7).
    if !b64url_len(&private_key, 32) || !b64url_len(&public_key, 1952) {
        return Err(unparsable(out));
    }
    Ok(Generated::MlDsa65Keypair {
        private_key,
        public_key,
    })
}

fn parse_ss2022(out: &str, cipher: &str) -> Result<Generated, GenerateError> {
    let mut v = fields(out, &["Cipher", "Password"], is_token)?.into_iter();
    let (got, password) = (v.next().unwrap_or_default(), v.next().unwrap_or_default());
    let key_len = if cipher.contains("aes-128") { 16 } else { 32 };
    let decoded = STANDARD.decode(&password);
    if got != cipher || !is_b64std(&password) || !decoded.is_ok_and(|v| v.len() == key_len) {
        return Err(unparsable(out));
    }
    Ok(Generated::Password { password })
}

fn parse_uuid(out: &str) -> Result<Generated, GenerateError> {
    let is_uuid = |s: &str| {
        let parts: Vec<&str> = s.split('-').collect();
        parts.iter().map(|p| p.len()).eq([8, 4, 4, 4, 12])
            && parts
                .iter()
                .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    let mut v = fields(out, &["VLESS/VMESS User ID"], is_token)?.into_iter();
    let uuid = v.next().unwrap_or_default();
    if !is_uuid(&uuid) {
        return Err(unparsable(out));
    }
    Ok(Generated::Uuid { uuid })
}

fn parse_vless_encryption(out: &str) -> Result<Generated, GenerateError> {
    let mut v = fields(out, &["encryption", "decryption"], is_token)?.into_iter();
    let (encryption, decryption) = (v.next().unwrap_or_default(), v.next().unwrap_or_default());
    let prefix = "mlkem768x25519plus.";
    if !encryption.starts_with(prefix) || !decryption.starts_with(prefix) {
        return Err(unparsable(out));
    }
    Ok(Generated::VlessEncryption {
        encryption,
        decryption,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const LEAK: &str = "LEAKEDPRIVATEKEYLEAKEDPRIVATEKEYLEAKED0123456789";

    fn fake() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh")
    }

    /// A symlink to the fake named `shoes-<mode>`, which the fake reads as its
    /// mode. Nothing is written, so no open write descriptor can leak into a
    /// concurrent fork and make the exec fail with ETXTBSY.
    fn fake_in_mode(dir: &std::path::Path, mode: &str) -> PathBuf {
        let p = dir.join(format!("shoes-{mode}"));
        std::os::unix::fs::symlink(fake(), &p).unwrap();
        p
    }

    // The sample outputs of specs/research/shoes-runtime.md §5.
    const REALITY: &str = "--------------------------------------------------------------------------------\nREALITY private key: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA\nREALITY public key: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbA\n--------------------------------------------------------------------------------\n";
    const SEED: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const PW32: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    const VERIFY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    fn ss() -> String {
        format!(
            "--------------------------------------------------------------------------------\nCipher: 2022-blake3-aes-256-gcm\nPassword: {PW32}\n--------------------------------------------------------------------------------\n"
        )
    }
    const UUID: &str = "--------------------------------------------------------------------------------\nVLESS/VMESS User ID: 6f1c2d3e-4a5b-4c7d-8e9f-0a1b2c3d4e5f\n--------------------------------------------------------------------------------\n";

    #[test]
    fn parses_reality_keypair() {
        assert_eq!(
            parse_reality(REALITY).unwrap(),
            Generated::RealityKeypair {
                private_key: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA".into(),
                public_key: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbA".into()
            }
        );
    }

    #[test]
    fn parses_mldsa65_keypair() {
        let out = &format!("mldsa65_seed: {SEED}\nmldsa65_verify: {VERIFY}\n");
        assert_eq!(
            parse_mldsa65(out).unwrap(),
            Generated::MlDsa65Keypair {
                private_key: SEED.into(),
                public_key: VERIFY.into()
            }
        );
    }

    #[test]
    fn parses_ss2022_password_and_checks_the_cipher() {
        assert_eq!(
            parse_ss2022(&ss(), "2022-blake3-aes-256-gcm").unwrap(),
            Generated::Password {
                password: PW32.into()
            }
        );
        assert!(parse_ss2022(&ss(), "2022-blake3-aes-128-gcm").is_err());
    }

    #[test]
    fn parses_uuid() {
        assert_eq!(
            parse_uuid(UUID).unwrap(),
            Generated::Uuid {
                uuid: "6f1c2d3e-4a5b-4c7d-8e9f-0a1b2c3d4e5f".into()
            }
        );
        assert!(parse_uuid("VLESS/VMESS User ID: not-a-uuid\n").is_err());
    }

    #[test]
    fn parses_vless_encryption_in_shoes_order() {
        // v0.3.7 prints the client string first.
        let out = "encryption: mlkem768x25519plus.native.0rtt.PUB\ndecryption: mlkem768x25519plus.native.600s.PRIV\n";
        assert_eq!(
            parse_vless_encryption(out).unwrap(),
            Generated::VlessEncryption {
                decryption: "mlkem768x25519plus.native.600s.PRIV".into(),
                encryption: "mlkem768x25519plus.native.0rtt.PUB".into()
            }
        );
    }

    #[test]
    fn parsers_are_strict() {
        assert!(parse_reality("REALITY private key: a\n").is_err());
        assert!(parse_reality(&format!("{REALITY}extra: line\n")).is_err());
        assert!(parse_reality("REALITY private key: a b\nREALITY public key: c\n").is_err());
        assert!(parse_reality("REALITY private key: a\nREALITY private key: b\n").is_err());
        assert!(parse_mldsa65("mldsa65_seed: x\n").is_err());
    }

    #[test]
    fn parsers_check_shapes() {
        let short = "REALITY private key: AAAA\nREALITY public key: AAAA\n";
        assert!(parse_reality(short).is_err());
        assert!(parse_mldsa65("mldsa65_seed: AAAA\nmldsa65_verify: AAAA\n").is_err());
        // A 128-bit cipher wants a 16-byte key, not 32.
        assert!(parse_ss2022(&ss(), "2022-blake3-aes-128-gcm").is_err());
        let bad_pw = ss().replace(PW32, "UGFzcw==");
        assert!(parse_ss2022(&bad_pw, "2022-blake3-aes-256-gcm").is_err());
        assert!(
            parse_vless_encryption("encryption: x.y\ndecryption: mlkem768x25519plus.a\n").is_err()
        );
        assert!(
            parse_vless_encryption("encryption: mlkem768x25519plus.a\ndecryption: y\n").is_err()
        );
    }

    #[test]
    fn wireguard_matches_rfc7748_vector() {
        use base64::Engine;
        // RFC 7748 §6.1, Alice: the private key is unclamped (first byte 0x77, last 0x2a), the
        // public key is the one derived with clamping.
        let raw: [u8; 32] =
            hex::decode("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
                .unwrap()
                .try_into()
                .unwrap();
        let mut clamped = raw;
        clamped[0] = 0x70;
        clamped[31] = 0x6a;
        let (private_key, public_key) = wireguard_from_bytes(raw);
        assert_eq!(STANDARD.decode(private_key).unwrap(), clamped);
        let public =
            hex::decode("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
                .unwrap();
        assert_eq!(STANDARD.decode(public_key).unwrap(), public);
    }

    #[test]
    fn wireguard_public_key_matches_the_keypair() {
        for _ in 0..20 {
            let Generated::WireguardKeypair {
                private_key,
                public_key,
            } = wireguard_keypair()
            else {
                panic!()
            };
            assert_eq!(
                wireguard_public_key(&private_key).unwrap(),
                Generated::WireguardPublicKey { public_key }
            );
        }
        // base64url (a Reality key) and the wrong length are refused.
        assert!(wireguard_public_key("dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo").is_err());
        assert!(wireguard_public_key("AAAA").is_err());
    }

    #[test]
    fn wireguard_private_keys_are_clamped() {
        use base64::Engine;
        for _ in 0..200 {
            let Generated::WireguardKeypair { private_key, .. } = wireguard_keypair() else {
                panic!()
            };
            let k = STANDARD.decode(private_key).unwrap();
            assert_eq!(k[0] & 7, 0);
            assert_eq!(k[31] & 128, 0);
            assert_ne!(k[31] & 64, 0);
        }
    }

    #[test]
    fn scrub_hides_key_like_text() {
        let s = scrub_output(&format!("failed: {LEAK} and more"));
        assert!(!s.contains(LEAK));
        assert!(s.contains("failed:"));
        // Separator lines are runs of dashes, not keys.
        let dashes = "-".repeat(80);
        assert_eq!(
            scrub_output(&format!("{dashes}\nx")),
            format!("{dashes}\nx")
        );
    }

    #[tokio::test]
    async fn runs_every_shoes_generator() {
        let bin = fake();
        let t = Duration::from_secs(10);
        let r = generate_with(&bin, GenerateRequest::RealityKeypair, t).await;
        assert!(matches!(r, Ok(Generated::RealityKeypair { .. })), "{r:?}");
        let r = generate_with(&bin, GenerateRequest::MlDsa65Keypair, t).await;
        assert!(matches!(r, Ok(Generated::MlDsa65Keypair { .. })), "{r:?}");
        let req = GenerateRequest::Ss2022Password {
            cipher: "2022-blake3-aes-128-gcm".into(),
        };
        assert!(matches!(
            generate_with(&bin, req, t).await,
            Ok(Generated::Password { .. })
        ));
        assert!(matches!(
            generate_with(&bin, GenerateRequest::Uuid, t).await,
            Ok(Generated::Uuid { .. })
        ));
        let req = GenerateRequest::VlessEncryption {
            auth: vec!["x25519".into(), "mlkem768".into()],
            mode: "xorpub".into(),
            rtt: "1rtt".into(),
            lifetime: "0s".into(),
        };
        let Ok(Generated::VlessEncryption { encryption, .. }) = generate_with(&bin, req, t).await
        else {
            panic!("vless-encryption");
        };
        // The fake echoes the argument vector it got.
        assert!(
            encryption
                .contains("--auth_x25519_--auth_mlkem768_--mode_xorpub_--rtt_1rtt_--lifetime_0s"),
            "{encryption}"
        );
    }

    #[tokio::test]
    async fn cipher_must_be_known() {
        for cipher in [
            "aes-256-gcm",
            "2022-blake3-aes-256-gcm; rm -rf /",
            "",
            "--help",
        ] {
            let req = GenerateRequest::Ss2022Password {
                cipher: cipher.into(),
            };
            let r = generate_with(&fake(), req, Duration::from_secs(5)).await;
            assert!(
                matches!(r, Err(GenerateError::Invalid(_))),
                "{cipher}: {r:?}"
            );
        }
    }

    #[tokio::test]
    async fn vless_encryption_arguments_are_validated() {
        let ok = || GenerateRequest::VlessEncryption {
            auth: vec!["x25519".into()],
            mode: "native".into(),
            rtt: "0rtt".into(),
            lifetime: "600s".into(),
        };
        let bad = |f: fn(&mut Vec<String>, &mut String, &mut String, &mut String)| {
            let GenerateRequest::VlessEncryption {
                mut auth,
                mut mode,
                mut rtt,
                mut lifetime,
            } = ok()
            else {
                unreachable!()
            };
            f(&mut auth, &mut mode, &mut rtt, &mut lifetime);
            GenerateRequest::VlessEncryption {
                auth,
                mode,
                rtt,
                lifetime,
            }
        };
        let cases = [
            bad(|a, _, _, _| a.push("rsa".into())),
            bad(|a, _, _, _| a.extend(vec!["x25519".to_string(); 9])),
            bad(|_, m, _, _| *m = "--mode".into()),
            bad(|_, _, r, _| *r = "2rtt".into()),
            bad(|_, _, _, l| *l = "5-1s".into()),
            bad(|_, _, _, l| *l = "70000s".into()),
            bad(|_, _, _, l| *l = "-5".into()),
            bad(|_, _, _, l| *l = "0s".into()),
            bad(|_, _, r, _| *r = "1rtt".into()),
        ];
        for req in cases {
            let r = generate_with(&fake(), req, Duration::from_secs(5)).await;
            assert!(matches!(r, Err(GenerateError::Invalid(_))), "{r:?}");
        }
        // The allowed shapes.
        for (rtt, life) in [("0rtt", "600s"), ("0rtt", "300-600s"), ("1rtt", "0s")] {
            let req = GenerateRequest::VlessEncryption {
                auth: vec![],
                mode: "random".into(),
                rtt: rtt.into(),
                lifetime: life.into(),
            };
            assert!(
                generate_with(&fake(), req, Duration::from_secs(5))
                    .await
                    .is_ok(),
                "{rtt} {life}"
            );
        }
    }

    #[tokio::test]
    async fn wireguard_public_matches_private() {
        use base64::Engine;
        use base64::engine::general_purpose::STANDARD;
        let Ok(Generated::WireguardKeypair {
            private_key,
            public_key,
        }) = generate(&fake(), GenerateRequest::WireguardKeypair).await
        else {
            panic!("wireguard");
        };
        let raw: [u8; 32] = STANDARD.decode(&private_key).unwrap().try_into().unwrap();
        let derived = x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from(raw));
        assert_eq!(STANDARD.encode(derived.as_bytes()), public_key);
        // Two calls differ.
        let Ok(Generated::WireguardKeypair {
            private_key: p2, ..
        }) = generate(&fake(), GenerateRequest::WireguardKeypair).await
        else {
            panic!()
        };
        assert_ne!(private_key, p2);
    }

    #[tokio::test]
    async fn short_id_is_16_hex() {
        let Ok(Generated::ShortId { short_id: id }) =
            generate(&fake(), GenerateRequest::ShortId).await
        else {
            panic!("short id");
        };
        assert_eq!(id.len(), 16);
        assert!(
            id.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        );
    }

    #[tokio::test]
    async fn generate_times_out() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_in_mode(dir.path(), "generate-hang");
        let start = std::time::Instant::now();
        let r = generate_with(&bin, GenerateRequest::Uuid, Duration::from_millis(300)).await;
        assert!(matches!(r, Err(GenerateError::Timeout)), "{r:?}");
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn garbage_output_is_a_parse_error_without_key_like_text() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_in_mode(dir.path(), "generate-garbage");
        let r = generate_with(
            &bin,
            GenerateRequest::RealityKeypair,
            Duration::from_secs(5),
        )
        .await;
        let Err(GenerateError::Shoes(text)) = r else {
            panic!("{r:?}");
        };
        assert!(text.contains("oops"), "{text}");
        assert!(!text.contains(LEAK), "{text}");
    }

    #[tokio::test]
    async fn failing_shoes_is_scrubbed_too() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_in_mode(dir.path(), "generate-fail");
        let req = GenerateRequest::Uuid;
        let r = generate_with(&bin, req, Duration::from_secs(5)).await;
        let Err(GenerateError::Shoes(text)) = r else {
            panic!("{r:?}");
        };
        assert!(text.contains("generation failed"), "{text}");
        assert!(!text.contains(LEAK), "{text}");
    }

    #[tokio::test]
    async fn missing_binary_is_reported() {
        let r = generate(
            std::path::Path::new("/nonexistent/shoes"),
            GenerateRequest::Uuid,
        )
        .await;
        assert!(matches!(r, Err(GenerateError::Shoes(_))), "{r:?}");
    }

    fn b64url_of(raw: &[u8]) -> String {
        use base64::Engine;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw)
    }

    async fn reality_public(private_key: &str) -> Result<Generated, GenerateError> {
        generate(
            &fake(),
            GenerateRequest::RealityPublicKey {
                private_key: private_key.into(),
            },
        )
        .await
    }

    #[tokio::test]
    async fn reality_public_key_matches_rfc7748_vector() {
        // RFC 7748 §6.1, Alice, as base64url without padding.
        let private =
            hex::decode("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
                .unwrap();
        let public =
            hex::decode("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
                .unwrap();
        assert_eq!(
            reality_public(&b64url_of(&private)).await.unwrap(),
            Generated::RealityPublicKey {
                public_key: b64url_of(&public)
            }
        );
    }

    #[tokio::test]
    async fn reality_public_key_round_trips_a_pair() {
        let secret =
            x25519_dalek::StaticSecret::from(<[u8; 32]>::try_from(random_bytes(32)).unwrap());
        let public = x25519_dalek::PublicKey::from(&secret);
        let Ok(Generated::RealityPublicKey { public_key }) =
            reality_public(&b64url_of(&secret.to_bytes())).await
        else {
            panic!()
        };
        assert_eq!(public_key, b64url_of(public.as_bytes()));
        assert_eq!(public_key.len(), 43);
    }

    #[tokio::test]
    async fn reality_public_key_refuses_bad_keys_without_echoing_them() {
        let wrong_len = b64url_of(&[7u8; 31]);
        for bad in ["not base64 !!", "", wrong_len.as_str(), "AAAA=", "+/+/"] {
            let Err(GenerateError::Invalid(m)) = reality_public(bad).await else {
                panic!("{bad:?}")
            };
            assert!(bad.is_empty() || !m.contains(bad), "{m}");
        }
    }
}
