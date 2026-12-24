//! A wallet's public setup (SCHEMA §6.3): reading a multisig vault's configuration file, an output
//! descriptor or an extended public key, and the addresses it makes. Public keys only. Every reason a
//! setup is refused is a fixed word, so that nothing of what was pasted is repeated.

use std::str::FromStr;

use bitcoin::secp256k1::{Secp256k1, VerifyOnly};
use bitcoin::{base58, Network};
use miniscript::descriptor::DescriptorType;
use miniscript::{Descriptor, DescriptorPublicKey, ForEachKey};
use serde_json::Value;

use crate::keys::looks_like_a_key;

/// Longer than any real one.
const LONGEST: usize = 20_000;

type Keys = Descriptor<DescriptorPublicKey>;

#[derive(Debug)]
pub struct Setup {
    /// Receiving addresses, then change; a setup may name only one kind.
    branches: Vec<Keys>,
}

/// Three formats: Caravan's JSON (which Unchained's file is), a descriptor, or an extended public key
/// with `kind` (`legacy`, `nested`, `segwit`, `taproot`) when its own letters don't say.
pub fn read(text: &str, kind: Option<&str>) -> Result<Setup, &'static str> {
    let text = text.trim();
    if text.is_empty() || text.len() > LONGEST {
        return Err("not_recognized");
    }
    if looks_like_a_key(text) || looks_like_seed_words(text) {
        return Err("private_key");
    }
    if text.starts_with('{') {
        return caravan(&serde_json::from_str(text).map_err(|_| "not_recognized")?);
    }
    if text.contains('(') {
        return descriptors(text);
    }
    single(text, kind)
}

/// A seed phrase has nothing else in it: 12 to 24 short words.
fn looks_like_seed_words(text: &str) -> bool {
    let words: Vec<&str> = text.split_whitespace().collect();
    (12..=25).contains(&words.len()) && words.iter().all(|w| (3..=8).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_alphabetic()))
}

/// The key as `xpub`, and the address type its first letters stand for (SLIP-132).
fn plain_xpub(key: &str) -> Result<(String, Option<&'static str>), &'static str> {
    let mut raw = base58::decode_check(key).map_err(|_| "not_recognized")?;
    if raw.len() != 78 {
        return Err("not_recognized");
    }
    let kind = match raw[..4] {
        [0x04, 0x88, 0xb2, 0x1e] => None,
        [0x04, 0x9d, 0x7c, 0xb2] => Some("nested"),
        [0x04, 0xb2, 0x47, 0x46] => Some("segwit"),
        // For multisig, whose type the file says.
        [0x02, 0x95, 0xb4, 0x3f] => Some("multisig"),
        [0x02, 0xaa, 0x7e, 0xd3] => Some("multisig"),
        [0x04, 0x35, 0x87, 0xcf] | [0x04, 0x4a, 0x52, 0x62] | [0x04, 0x5f, 0x1c, 0xf6] | [0x02, 0x42, 0x89, 0xef] | [0x02, 0x57, 0x54, 0x83] => return Err("wrong_network"),
        _ => return Err("not_recognized"),
    };
    raw[..4].copy_from_slice(&[0x04, 0x88, 0xb2, 0x1e]);
    Ok((base58::encode_check(&raw), kind))
}

fn caravan(v: &Value) -> Result<Setup, &'static str> {
    match v["network"].as_str().map(str::to_ascii_lowercase).as_deref() {
        Some("mainnet") | None => {}
        Some(_) => return Err("wrong_network"),
    }
    let keys = v["extendedPublicKeys"].as_array().ok_or("not_recognized")?;
    let need = v["quorum"]["requiredSigners"].as_u64().ok_or("not_recognized")?;
    if v["quorum"]["totalSigners"].as_u64().is_some_and(|n| n != keys.len() as u64) || need == 0 || need > keys.len() as u64 {
        return Err("not_recognized");
    }
    let keys = keys.iter().map(|k| Ok(plain_xpub(k["xpub"].as_str().ok_or("not_recognized")?.trim())?.0)).collect::<Result<Vec<_>, &'static str>>()?;
    let of = |branch: u8| {
        let keys: Vec<String> = keys.iter().map(|k| format!("{k}/{branch}/*")).collect();
        let inner = format!("sortedmulti({need},{})", keys.join(","));
        match v["addressType"].as_str() {
            Some("P2SH") => Ok(format!("sh({inner})")),
            Some("P2SH-P2WSH") => Ok(format!("sh(wsh({inner}))")),
            Some("P2WSH") => Ok(format!("wsh({inner})")),
            _ => Err("not_recognized"),
        }
    };
    Setup::of(&[of(0)?, of(1)?])
}

fn single(text: &str, kind: Option<&str>) -> Result<Setup, &'static str> {
    // `[fingerprint/84h/0h/0h]xpub…`: the path says the type too.
    let (origin, key) = match text.strip_prefix('[').and_then(|t| t.split_once(']')) {
        Some((o, k)) => (Some(o), k),
        None => (None, text),
    };
    let (key, by_letters) = plain_xpub(key.trim())?;
    let by_path = origin.and_then(|o| o.split('/').nth(1)).and_then(|p| match p.trim_end_matches(['h', 'H', '\'']) {
        "44" => Some("legacy"),
        "49" => Some("nested"),
        "84" => Some("segwit"),
        "86" => Some("taproot"),
        _ => None,
    });
    let of = |branch: u8| {
        let k = format!("{key}/{branch}/*");
        match by_letters.or(kind).or(by_path) {
            Some("legacy") => Ok(format!("pkh({k})")),
            Some("nested") => Ok(format!("sh(wpkh({k}))")),
            Some("segwit") => Ok(format!("wpkh({k})")),
            Some("taproot") => Ok(format!("tr({k})")),
            // One key of several says nothing about the wallet's addresses.
            Some("multisig") => Err("needs_all_keys"),
            _ => Err("choose_type"),
        }
    };
    Setup::of(&[of(0)?, of(1)?])
}

/// Extended keys in a descriptor as `xpub`, whichever letters a wallet wrote them with.
fn with_plain_keys(d: &str) -> Result<String, &'static str> {
    let mut out = String::new();
    let mut word = String::new();
    let mut changed = false;
    for c in d.chars().chain(['\n']) {
        if c.is_ascii_alphanumeric() {
            word.push(c);
            continue;
        }
        if word.len() > 100 && word[1..].starts_with("pub") {
            let plain = plain_xpub(&word)?.0;
            changed |= plain != word;
            out.push_str(&plain);
        } else {
            out.push_str(&word);
        }
        word.clear();
        out.push(c);
    }
    let out = out.trim_end().to_string();
    // The checksum was of the text as it came.
    Ok(if changed { out.split('#').next().unwrap_or_default().to_string() } else { out })
}

fn descriptors(text: &str) -> Result<Setup, &'static str> {
    // Wallets export them with remarks between, and often the pair both together and apart.
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| l.contains('(') && !l.starts_with('#')).collect();
    if let Some(both) = lines.iter().find(|l| l.contains('<')) {
        return Setup::of(&[with_plain_keys(both)?]);
    }
    match lines[..] {
        [one] => {
            let one = with_plain_keys(one)?;
            let d = Keys::from_str(&one).map_err(|_| "not_recognized")?;
            let bare = one.split('#').next().unwrap_or_default();
            if !d.has_wildcard() {
                // Only the account's keys: the usual two branches below them.
                let branched = |n: u8| add_to_keys(bare, &format!("/{n}/*"));
                return Setup::of(&[branched(0), branched(1)]);
            }
            if bare.contains("/0/*") && !bare.contains("/1/*") {
                return Setup::of(&[one.clone(), bare.replace("/0/*", "/1/*")]);
            }
            Setup::of(&[one])
        }
        [receive, change] => Setup::of(&[with_plain_keys(receive)?, with_plain_keys(change)?]),
        _ => Err("not_recognized"),
    }
}

/// `tail` after each extended key.
fn add_to_keys(d: &str, tail: &str) -> String {
    let mut out = String::new();
    let mut in_key = false;
    for (i, c) in d.char_indices() {
        if d[i..].starts_with("xpub") {
            in_key = true;
        }
        if in_key && matches!(c, ')' | ',') {
            out.push_str(tail);
            in_key = false;
        }
        out.push(c);
    }
    out
}

impl Setup {
    fn of(list: &[String]) -> Result<Setup, &'static str> {
        let mut branches = vec![];
        for d in list {
            let d = Keys::from_str(d).map_err(|_| "not_recognized")?;
            if d.is_multipath() {
                branches.extend(d.into_single_descriptors().map_err(|_| "not_recognized")?);
            } else {
                branches.push(d);
            }
        }
        let setup = Setup { branches };
        let good = |d: &Keys| d.sanity_check().is_ok() && d.has_wildcard() && d.for_each_key(|k| !k.has_hardened_step()) && !matches!(d.desc_type(), DescriptorType::Bare);
        if setup.branches.is_empty() || setup.branches.len() > 2 || !setup.branches.iter().all(good) {
            return Err("not_recognized");
        }
        // Also proves that the keys derive, and are for the main network.
        for b in 0..setup.branches.len() {
            setup.address(b, 0).ok_or("not_recognized")?;
        }
        Ok(setup)
    }

    pub fn branches(&self) -> usize {
        self.branches.len()
    }

    pub fn address(&self, branch: usize, index: u32) -> Option<String> {
        thread_local!(static SECP: Secp256k1<VerifyOnly> = Secp256k1::verification_only());
        let d = SECP.with(|s| self.branches.get(branch)?.derived_descriptor(s, index).ok())?;
        d.address(Network::Bitcoin).ok().map(|a| a.to_string())
    }

    /// What to keep, and what `stored` reads.
    pub fn to_stored(&self) -> String {
        self.branches.iter().map(|d| d.to_string()).collect::<Vec<_>>().join("\n")
    }

    pub fn stored(text: &str) -> Option<Setup> {
        Setup::of(&text.lines().map(str::to_string).collect::<Vec<_>>()).ok()
    }

    /// What it is, in words that give nothing of it away.
    pub fn describe(&self) -> String {
        let d = &self.branches[0];
        let mut keys = 0;
        d.for_each_key(|_| {
            keys += 1;
            true
        });
        let text = d.to_string();
        let need = text.split_once("multi(").and_then(|(_, t)| t.split(',').next()).and_then(|n| n.parse::<u32>().ok());
        match need {
            Some(n) => format!("{n} of {keys} multisig"),
            None if keys == 1 => "single key".into(),
            None => format!("{keys} keys"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Published test keys, from Caravan's fixtures (MIT) and BIPs 49, 84 and 86. Nobody's wallet.
    const A45: &str = "xpub6CCHViYn5VzPfSR7baop9FtGcbm3UnqHwa54Z2eNvJnRFCJCdo9HtCYoLJKZCoATMLUowDDA1BMGfQGauY3fDYU3HyMzX4NDkoLYCSkLpbH";
    const B45: &str = "xpub6Ca5CwTgRASgkXbXE5TeddTP9mPCbYHreCpmGt9dhz9y6femstHGCoFESHHKKRcm414xMKnuLjP9LDS7TwaJC9n5gxua6XB1rwPcC6hqDub";
    const A1: &str = "xpub6DcqYQxnbefzEBJF6osEuT5yXoHVZu1YCCsS5YkATvqD2h7tdMBgdBrUXk26FrJwawDGX6fHKPvhhZxKc5b8dPAPb8uANDhsjAPMJqTFDjH";
    const B1: &str = "xpub6EwJjKaiocGvo9f7XSGXGwzo1GLB1URxSZ5Ccp1wqdxNkhrSoqNQkC2CeMsU675urdmFJLHSX62xz56HGcnn6u21wRy6uipovmzaE65PfBp";
    const A2: &str = "xpub6DcqYQxnbefzFkaRBK63FSE2GzNuNnNhFGw1xV9RioVG7av6r3JDf1aELqBSq5gt5487CtNxvVtaiJjQU2HQWzgG5NzLyTPbYav6otW8qEc";
    const B2: &str = "xpub6EwJjKaiocGvqSuM2jRZSuQ9HEddiFUFu9RdjE47zG7kXVNDQpJ3GyvskwYiLmvU4SBTNZyv8UH53QcmFEE23YwozE61V3dwzZJEFQr6H2b";
    const P2WSH: &str = "bc1qf9asympax4r6xrndsqrw8p0qxe40tm9zkk69tkrc8p6eg8ju075sjeekkt";
    const ZPUB: &str = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
    const XPUB86: &str = "xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ";

    fn vault(kind: &str, a: &str, b: &str) -> String {
        serde_json::json!({
            "name": "Test", "addressType": kind, "network": "mainnet", "client": {"type": "public"},
            "quorum": {"requiredSigners": 2, "totalSigners": 2}, "startingAddressIndex": 0,
            "extendedPublicKeys": [{"name": "one", "bip32Path": "m/45'/0'/100'", "xpub": a, "xfp": "f57ec65d"}, {"name": "two", "bip32Path": "Unknown", "xpub": b}],
        })
        .to_string()
    }

    #[test]
    fn vault_files_make_the_published_addresses() {
        for (kind, a, b, want) in [("P2SH", A45, B45, "3PiCF26aq57Wo5DJEbFNTVwD1bLCUEpAYZ"), ("P2SH-P2WSH", A1, B1, "348PsXezZAHcW7RjmCoMJ8PHWx1QBTXJvm"), ("P2WSH", A2, B2, P2WSH)] {
            // The keys' order in the file doesn't matter.
            for text in [vault(kind, a, b), vault(kind, b, a)] {
                let s = read(&text, None).unwrap();
                assert_eq!((s.address(0, 0).as_deref(), s.branches()), (Some(want), 2), "{kind}");
                assert_eq!(s.describe(), "2 of 2 multisig");
                assert_ne!(s.address(1, 0), s.address(0, 0));
                let again = Setup::stored(&s.to_stored()).unwrap();
                assert_eq!((again.address(0, 7), again.address(1, 3)), (s.address(0, 7), s.address(1, 3)));
            }
        }
    }

    #[test]
    fn single_keys_make_the_published_addresses() {
        let s = read(ZPUB, None).unwrap();
        assert_eq!(s.address(0, 0).unwrap(), "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
        assert_eq!(s.address(0, 1).unwrap(), "bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g");
        assert_eq!(s.address(1, 0).unwrap(), "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el");
        assert_eq!(s.describe(), "single key");
        assert_eq!(read(XPUB86, None).unwrap_err(), "choose_type");
        let s = read(XPUB86, Some("taproot")).unwrap();
        assert_eq!(s.address(0, 0).unwrap(), "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr");
        assert_eq!(s.address(1, 0).unwrap(), "bc1p3qkhfews2uk44qtvauqyr2ttdsw7svhkl9nkm9s9c3x4ax5h60wqwruhk7");
        assert_eq!(read(&format!("[73c5da0a/86'/0'/0']{XPUB86}"), None).unwrap().address(0, 0), s.address(0, 0));
        // The same account key under the older address types.
        let as_x = plain_xpub(ZPUB).unwrap().0;
        assert_eq!(read(&as_x, Some("segwit")).unwrap().address(0, 0).unwrap(), "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
        assert!(read(&as_x, Some("legacy")).unwrap().address(0, 0).unwrap().starts_with('1'));
        assert!(read(&as_x, Some("nested")).unwrap().address(0, 0).unwrap().starts_with('3'));
    }

    #[test]
    fn descriptors_in_each_way_wallets_write_them() {
        let one = |b: &str| format!("wsh(sortedmulti(2,[f57ec65d/48h/0h/100h/2h]{A2}{b},{B2}{b}))");
        let want = read(&vault("P2WSH", A2, B2), None).unwrap();
        for text in [
            one("/0/*"),
            one("/<0;1>/*"),
            one(""),
            format!("{}\n{}", one("/0/*"), one("/1/*")),
            format!("# Receive and change:\n{}\n\n# Receive:\n{}\n# Change:\n{}\n", one("/<0;1>/*"), one("/0/*"), one("/1/*")),
            format!("{:#}", Keys::from_str(&one("/0/*")).unwrap()),
            Keys::from_str(&one("/0/*")).unwrap().to_string(),
        ] {
            let s = read(&text, None).unwrap_or_else(|e| panic!("{e}: {text}"));
            assert_eq!((s.address(0, 0).unwrap().as_str(), s.address(0, 5), s.address(1, 5)), (P2WSH, want.address(0, 5), want.address(1, 5)), "{text}");
        }
        assert_eq!(read(&format!("wpkh({ZPUB}/0/*)"), None).unwrap().address(1, 0).unwrap(), "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el");
    }

    #[test]
    fn what_is_not_a_public_setup_is_refused_by_a_fixed_word() {
        let good = Keys::from_str(&format!("wpkh({}/0/*)", plain_xpub(ZPUB).unwrap().0)).unwrap().to_string();
        let wrong_sum = format!("{}qqqqqqqq", &good[..good.len() - 8]);
        let private = format!("xprv{}", "9".repeat(107));
        let three = vault("P2WSH", A2, B2).replace("\"totalSigners\":2", "\"totalSigners\":3");
        for (text, want) in [
            ("", "not_recognized"),
            ("hello", "not_recognized"),
            ("{", "not_recognized"),
            ("{}", "not_recognized"),
            (three.as_str(), "not_recognized"),
            (wrong_sum.as_str(), "not_recognized"),
            (&vault("P2TR", A2, B2), "not_recognized"),
            (&vault("P2WSH", A2, &B2[..100]), "not_recognized"),
            (&vault("P2WSH", A2, B2).replace("mainnet", "testnet"), "wrong_network"),
            (private.as_str(), "private_key"),
            (&format!("wpkh({private}/0/*)"), "private_key"),
            (&vault("P2WSH", A2, &private), "private_key"),
            (&"zebra ".repeat(12), "private_key"),
            (&format!("wpkh({A2}/0h/*)"), "not_recognized"),
            (&"x".repeat(LONGEST + 1), "not_recognized"),
        ] {
            assert_eq!(read(text, None).err(), Some(want), "{}", &text[..text.len().min(60)]);
        }
    }
}
