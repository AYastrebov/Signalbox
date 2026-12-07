//! AmneziaWG parameters (specs/32-amneziawg.md, stage 1): the values of a WireGuard entry's
//! `amnezia` block, made at random.
//!
//! A parameter set has to be valid and also good: several valid sets connect and then run at a
//! fraction of the speed. The ranges are docker-amneziawg's (`gen-awg-params.sh`), which were
//! measured.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Serialize;

use crate::accounts::random_bytes;

/// The protocol version a set is for. 1.x is refused by shoes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AmneziaVersion {
    V2_0,
    /// Adds header protection and random trailers. Needs a client that knows them.
    V3_1,
}

impl AmneziaVersion {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "2.0" => Some(Self::V2_0),
            "3.1" => Some(Self::V3_1),
            _ => None,
        }
    }
}

/// A generated `amnezia` block, under shoes' key names.
///
/// `content_padding_addition` is never set (it costs about 22% of the download speed), nor
/// `disable_cookies`.
#[derive(Debug, Clone, PartialEq, Serialize, utoipa::ToSchema)]
pub struct AmneziaParams {
    pub jc: u32,
    pub jmin: u32,
    pub jmax: u32,
    pub s1: u32,
    pub s2: u32,
    pub s3: u32,
    pub s4: u32,
    /// An inclusive range, `lo-hi`.
    pub h1: String,
    pub h2: String,
    pub h3: String,
    pub h4: String,
    pub i1: String,
    /// 3.1 only: base64 of 32 random bytes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header_protection_key: Option<String>,
    /// 3.1 only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub random_trailers: Option<bool>,
}

/// A QUIC Initial of 1200 bytes: the long header, an 8-byte connection id, no source id and no
/// token, then the length, packet number and payload. One `<r 1178>` would do; some clients'
/// parsers take no more than 1000 in one tag.
const QUIC_INITIAL: &str =
    "<b 0xc3><b 0x00000001><b 0x08><r 8><b 0x00><b 0x00><b 0x449e><r 4><r 1000><r 178>";

/// How many values each of `h1` to `h4` spans.
const HEADER_SPAN: u32 = 50_000_000;

pub fn generate(version: AmneziaVersion) -> AmneziaParams {
    let jmin = between(40, 80);
    let (s1, s2, s3, s4) = match version {
        AmneziaVersion::V2_0 => {
            let s1 = between(15, 150);
            // An initiation is 148 bytes and a response 92: padded to one length, they would be
            // hard to tell apart for the receiver and a pattern for anyone watching.
            let s2 = loop {
                let s2 = between(15, 150);
                if s2 != s1 + 56 {
                    break s2;
                }
            };
            (s1, s2, between(8, 55), between(4, 20))
        }
        // At least 12 for header protection. One value for all four: with random trailers and
        // wide header ranges, unequal prefixes make the receiver misread about 3.5% of packets,
        // and uploads collapse.
        AmneziaVersion::V3_1 => {
            let s = between(12, 20);
            (s, s, s, s)
        }
    };
    let v3 = version == AmneziaVersion::V3_1;
    AmneziaParams {
        jc: between(3, 8),
        jmin,
        jmax: jmin + between(50, 250),
        s1,
        s2,
        s3,
        s4,
        h1: header(0),
        h2: header(1),
        h3: header(2),
        h4: header(3),
        i1: QUIC_INITIAL.to_string(),
        header_protection_key: v3.then(|| STANDARD.encode(random_bytes(32))),
        random_trailers: v3.then_some(true),
    }
}

/// A range inside quarter `q` (0 to 3) of the 32-bit space, so the four can't overlap. The first
/// starts past 4: plain WireGuard's message types are 1 to 4.
fn header(q: u32) -> String {
    const QUARTER: u32 = 1 << 30;
    let first = (q * QUARTER).max(5);
    let last = q * QUARTER + (QUARTER - HEADER_SPAN);
    let lo = between(first, last);
    format!("{lo}-{}", lo + (HEADER_SPAN - 1))
}

/// A uniform number from `lo` to `hi`, both included (rejection sampling, no modulo bias).
fn between(lo: u32, hi: u32) -> u32 {
    let span = u64::from(hi - lo) + 1;
    let limit = (1u64 << 32) / span * span;
    loop {
        let mut raw = [0u8; 4];
        raw.copy_from_slice(&random_bytes(4));
        let n = u64::from(u32::from_le_bytes(raw));
        if n < limit {
            return lo + (n % span) as u32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(s: &str) -> (u32, u32) {
        let (lo, hi) = s.split_once('-').unwrap();
        (lo.parse().unwrap(), hi.parse().unwrap())
    }

    fn check_common(p: &AmneziaParams) {
        assert!((3..=8).contains(&p.jc), "{p:?}");
        assert!((40..=80).contains(&p.jmin), "{p:?}");
        assert!((50..=250).contains(&(p.jmax - p.jmin)), "{p:?}");
        let mut end = 4;
        for (q, h) in [&p.h1, &p.h2, &p.h3, &p.h4].into_iter().enumerate() {
            let (lo, hi) = range(h);
            assert!(lo > end, "{p:?}");
            assert_eq!(hi - lo + 1, HEADER_SPAN, "{p:?}");
            assert_eq!(lo >> 30, q as u32, "{p:?}");
            assert_eq!(hi >> 30, q as u32, "{p:?}");
            end = hi;
        }
    }

    #[test]
    fn a_thousand_sets_of_2_0_keep_their_constraints() {
        for _ in 0..1000 {
            let p = generate(AmneziaVersion::V2_0);
            check_common(&p);
            assert!((15..=150).contains(&p.s1), "{p:?}");
            assert!((15..=150).contains(&p.s2), "{p:?}");
            assert_ne!(p.s1 + 56, p.s2, "{p:?}");
            assert!((8..=55).contains(&p.s3), "{p:?}");
            assert!((4..=20).contains(&p.s4), "{p:?}");
            assert_eq!((&p.header_protection_key, p.random_trailers), (&None, None));
        }
    }

    #[test]
    fn a_thousand_sets_of_3_1_keep_their_constraints() {
        let mut keys = std::collections::HashSet::new();
        for _ in 0..1000 {
            let p = generate(AmneziaVersion::V3_1);
            check_common(&p);
            assert!((12..=20).contains(&p.s1), "{p:?}");
            assert_eq!([p.s2, p.s3, p.s4], [p.s1; 3], "{p:?}");
            assert_eq!(p.random_trailers, Some(true));
            let key = p.header_protection_key.unwrap();
            assert_eq!(STANDARD.decode(&key).unwrap().len(), 32);
            assert!(keys.insert(key), "a key came twice");
        }
    }

    /// Only the keys of the version are in the answer, so it can be used as the block as it is.
    #[test]
    fn serializes_as_an_amnezia_block() {
        let v = serde_json::to_value(generate(AmneziaVersion::V2_0)).unwrap();
        assert_eq!(
            v.as_object().unwrap().keys().collect::<Vec<_>>(),
            [
                "jc", "jmin", "jmax", "s1", "s2", "s3", "s4", "h1", "h2", "h3", "h4", "i1"
            ]
        );
        let v = serde_json::to_value(generate(AmneziaVersion::V3_1)).unwrap();
        assert_eq!(v["random_trailers"], true);
    }

    /// The header the length field of a QUIC Initial promises: 1200 bytes in all, the least a
    /// QUIC client may send.
    #[test]
    fn the_signature_packet_is_a_1200_byte_quic_initial() {
        let mut len = 0;
        for tag in QUIC_INITIAL.trim_matches(['<', '>']).split("><") {
            let (kind, value) = tag.split_once(' ').unwrap();
            len += match kind {
                "b" => (value.len() - 2) / 2,
                "r" => {
                    let n: usize = value.parse().unwrap();
                    assert!(n <= 1000);
                    n
                }
                _ => panic!("{tag}"),
            };
        }
        assert_eq!(len, 1200);
    }

    #[test]
    fn between_covers_both_ends() {
        let seen: std::collections::HashSet<u32> = (0..500).map(|_| between(3, 8)).collect();
        assert_eq!(seen.len(), 6);
        assert!(seen.iter().all(|n| (3..=8).contains(n)));
        assert_eq!(between(7, 7), 7);
    }

    #[test]
    fn versions() {
        assert_eq!(AmneziaVersion::parse("2.0"), Some(AmneziaVersion::V2_0));
        assert_eq!(AmneziaVersion::parse("3.1"), Some(AmneziaVersion::V3_1));
        for bad in ["", "1.5", "2", "3.0"] {
            assert_eq!(AmneziaVersion::parse(bad), None, "{bad}");
        }
    }
}
