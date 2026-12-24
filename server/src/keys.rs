//! Refuses private keys wherever text is stored (SCHEMA §0 rule 3, INVARIANTS N11). It says which
//! field, never what was in it.

use homebrew_server::records::Record;
use serde_json::Value;

const BECH32: &str = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

fn base58(c: char) -> bool {
    c.is_ascii_alphanumeric() && !"0OIl".contains(c)
}

/// Whether the text holds something shaped like a Nostr secret key, an extended private key or a
/// WIF key. Words of a seed phrase can't be told from other words.
pub fn looks_like_a_key(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    for prefix in ["nsec1", "ncryptsec1"] {
        let hit = |at: usize| lower[at + prefix.len()..].chars().take_while(|c| BECH32.contains(*c)).count() >= 50;
        if lower.match_indices(prefix).any(|(at, _)| hit(at)) {
            return true;
        }
    }
    // xprv, and the other letters wallets use for other address types and test networks.
    let extended = |at: usize| at > 0 && "xyztuvXYZTUV".contains(text[..at].chars().next_back().unwrap_or(' ')) && text[at..].chars().take_while(|c| base58(*c)).count() >= 80;
    if text.match_indices("prv").any(|(at, _)| extended(at)) {
        return true;
    }
    text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| w.chars().all(base58)).any(|w| {
        let first = w.chars().next().unwrap_or(' ');
        (w.len() == 51 && "59".contains(first)) || (w.len() == 52 && "KLc".contains(first))
    })
}

fn inside(v: &Value) -> bool {
    match v {
        Value::String(s) => looks_like_a_key(s),
        Value::Array(a) => a.iter().any(inside),
        Value::Object(m) => m.iter().any(|(k, v)| looks_like_a_key(k) || inside(v)),
        _ => false,
    }
}

/// The first field of a record that holds one.
pub fn found_in(rec: &Record) -> Option<String> {
    if let Some((k, _)) = rec.fields.iter().find(|(_, v)| inside(v)) {
        return Some(k.clone());
    }
    if rec.external_id.as_deref().is_some_and(looks_like_a_key) {
        return Some("external_id".into());
    }
    if let Some((k, _)) = rec.extensions.iter().find(|(k, v)| looks_like_a_key(k) || inside(v)) {
        return Some(if looks_like_a_key(k) { "extensions".into() } else { k.clone() });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::looks_like_a_key;

    #[test]
    fn tells_keys_from_ordinary_text() {
        let data = BECH.repeat(2)[..58].to_string();
        for text in [
            format!("nsec1{data}"),
            format!("NSEC1{}", data.to_uppercase()),
            format!("my key is nsec1{data}."),
            format!("xprv9s21{}", "Z".repeat(103)),
            format!("seed:zprv{}", "A".repeat(107)),
            format!("K{}", "w".repeat(51)),
            format!("note 5{} end", "J".repeat(50)),
        ] {
            assert!(looks_like_a_key(&text), "[N11] {text}");
        }
        for text in [
            "", "nsec1", "Cold storage", "xprv", "bc1qmadeupmadeupmadeupmadeupmadeupmadeup00", "m/84'/0'/0'/0/3", "ORDER-51-KL",
            &"ab12".repeat(16),
            &format!("xpub6{}", "C".repeat(106)),
            &format!("npub1{data}"),
        ] {
            assert!(!looks_like_a_key(text), "[N11] {text}");
        }
    }

    const BECH: &str = super::BECH32;
}
