//! JSON that keeps numbers as they were written. `serde_json` reads `43210.123456789012` through a
//! float; an export's dollars must not go that way (SCHEMA §8.5 T1). From FiatLife's importer.

use serde_json::{Map, Number, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    /// The number's own spelling.
    Num(String),
    Str(String),
    Arr(Vec<J>),
    /// In order; a repeated key keeps its last value, as the apps' parsers do.
    Obj(Vec<(String, J)>),
}

const MAX_DEPTH: usize = 100;

pub fn parse(b: &[u8]) -> Option<J> {
    let mut p = P { s: std::str::from_utf8(b).ok()?, i: 0 };
    let v = p.value(0)?;
    p.ws();
    (p.i == p.s.len()).then_some(v)
}

struct P<'a> {
    s: &'a str,
    i: usize,
}

impl P<'_> {
    fn peek(&self) -> u8 {
        self.s.as_bytes().get(self.i).copied().unwrap_or(0)
    }
    fn ws(&mut self) {
        while matches!(self.peek(), b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }
    fn eat(&mut self, c: u8) -> bool {
        self.ws();
        let hit = self.peek() == c;
        self.i += hit as usize;
        hit
    }
    fn word(&mut self, w: &str, v: J) -> Option<J> {
        self.s[self.i..].starts_with(w).then(|| {
            self.i += w.len();
            v
        })
    }
    fn value(&mut self, depth: usize) -> Option<J> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.ws();
        match self.peek() {
            b'n' => self.word("null", J::Null),
            b't' => self.word("true", J::Bool(true)),
            b'f' => self.word("false", J::Bool(false)),
            b'"' => self.string().map(J::Str),
            b'[' => {
                self.i += 1;
                let mut a = vec![];
                if self.eat(b']') {
                    return Some(J::Arr(a));
                }
                loop {
                    a.push(self.value(depth + 1)?);
                    if self.eat(b']') {
                        return Some(J::Arr(a));
                    }
                    self.eat(b',').then_some(())?;
                }
            }
            b'{' => {
                self.i += 1;
                let mut o: Vec<(String, J)> = vec![];
                let mut at = std::collections::HashMap::new();
                if self.eat(b'}') {
                    return Some(J::Obj(o));
                }
                loop {
                    self.ws();
                    let k = self.string()?;
                    self.eat(b':').then_some(())?;
                    let v = self.value(depth + 1)?;
                    match at.get(&k) {
                        Some(&n) => o[n] = (k, v),
                        None => {
                            at.insert(k.clone(), o.len());
                            o.push((k, v));
                        }
                    }
                    if self.eat(b'}') {
                        return Some(J::Obj(o));
                    }
                    self.eat(b',').then_some(())?;
                }
            }
            _ => self.number(),
        }
    }
    fn string(&mut self) -> Option<String> {
        let b = self.s.as_bytes();
        let start = self.i;
        (self.peek() == b'"').then_some(())?;
        let mut i = start + 1;
        while *b.get(i)? != b'"' {
            i += if b[i] == b'\\' { 2 } else { 1 };
        }
        self.i = i + 1;
        serde_json::from_str(self.s.get(start..=i)?).ok()
    }
    fn number(&mut self) -> Option<J> {
        let start = self.i;
        while matches!(self.peek(), b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E') {
            self.i += 1;
        }
        let t = &self.s[start..self.i];
        Dec::parse(t).map(|_| J::Num(t.to_string()))
    }
}

impl J {
    pub fn get(&self, k: &str) -> Option<&J> {
        match self {
            J::Obj(o) => o.iter().find(|(n, _)| n == k).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn str(&self) -> Option<&str> {
        match self {
            J::Str(s) => Some(s),
            _ => None,
        }
    }
    pub fn arr(&self) -> Option<&[J]> {
        match self {
            J::Arr(a) => Some(a),
            _ => None,
        }
    }
    pub fn int(&self) -> Option<i64> {
        match self {
            J::Num(n) => Dec::parse(n)?.int(),
            _ => None,
        }
    }
    pub fn f64(&self) -> Option<f64> {
        match self {
            J::Num(n) => n.parse().ok().filter(|f: &f64| f.is_finite()),
            _ => None,
        }
    }

    /// As the server stores JSON. A number a float can't hold exactly is stored as the nearest one,
    /// and its place and spelling are added to `inexact`.
    pub fn value(&self, at: &str, inexact: &mut Map<String, Value>) -> Value {
        match self {
            J::Null => Value::Null,
            J::Bool(b) => Value::Bool(*b),
            J::Str(s) => Value::String(s.clone()),
            J::Num(n) => {
                let d = Dec::parse(n).expect("parsed");
                if let Some(i) = d.int() {
                    return Value::Number(i.into());
                }
                let f = self.f64();
                if f.map(|f| Dec::parse(&format!("{f:e}")) == Some(d)) != Some(true) {
                    inexact.insert(at.to_string(), Value::String(n.clone()));
                }
                f.and_then(Number::from_f64).map_or(Value::Null, Value::Number)
            }
            J::Arr(a) => Value::Array(a.iter().enumerate().map(|(i, v)| v.value(&format!("{at}/{i}"), inexact)).collect()),
            J::Obj(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), v.value(&format!("{at}/{}", escape(k)), inexact))).collect()),
        }
    }

    /// The same JSON, every number as it was spelled.
    pub fn text(&self) -> String {
        self.write(false)
    }

    /// One text for equal JSON: keys sorted, and each number in one spelling.
    pub fn canonical(&self) -> String {
        self.write(true)
    }

    fn write(&self, canonical: bool) -> String {
        let quoted = |s: &str| Value::String(s.into()).to_string();
        match self {
            J::Null => "null".into(),
            J::Bool(b) => b.to_string(),
            J::Num(n) if canonical => Dec::parse(n).map_or_else(|| n.clone(), |d| d.one_spelling()),
            J::Num(n) => n.clone(),
            J::Str(s) => quoted(s),
            J::Arr(a) => format!("[{}]", a.iter().map(|v| v.write(canonical)).collect::<Vec<_>>().join(",")),
            J::Obj(o) => {
                let mut pairs: Vec<&(String, J)> = o.iter().collect();
                if canonical {
                    pairs.sort_by(|a, b| a.0.cmp(&b.0));
                }
                format!("{{{}}}", pairs.iter().map(|(k, v)| format!("{}:{}", quoted(k), v.write(canonical))).collect::<Vec<_>>().join(","))
            }
        }
    }

    /// Whether any text in here, a key included, is one `f` finds.
    pub fn any_text(&self, f: &impl Fn(&str) -> bool) -> bool {
        match self {
            J::Str(s) => f(s),
            J::Arr(a) => a.iter().any(|v| v.any_text(f)),
            J::Obj(o) => o.iter().any(|(k, v)| f(k) || v.any_text(f)),
            _ => false,
        }
    }
}

/// A key inside a JSON pointer.
pub fn escape(k: &str) -> String {
    k.replace('~', "~0").replace('/', "~1")
}

/// A decimal number: `digits` × 10^`exp`, without zeros at either end. Zero has no digits.
#[derive(Debug, Clone, PartialEq)]
pub struct Dec {
    neg: bool,
    digits: String,
    exp: i64,
}

impl Dec {
    /// JSON's number grammar.
    pub fn parse(s: &str) -> Option<Dec> {
        let (neg, t) = s.strip_prefix('-').map_or((false, s), |t| (true, t));
        let (mant, e) = match t.find(['e', 'E']) {
            Some(i) => (&t[..i], &t[i + 1..]),
            None => (t, "0"),
        };
        let digits_only = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        let (int, frac) = match mant.split_once('.') {
            Some((i, f)) => (i, digits_only(f).then_some(f)?),
            None => (mant, ""),
        };
        if !digits_only(int) || (int.len() > 1 && int.starts_with('0')) || !digits_only(e.strip_prefix(['+', '-']).unwrap_or(e)) {
            return None;
        }
        // An exponent past any real size is as good as infinite either way.
        let e: i64 = e.parse().unwrap_or(if e.starts_with('-') { i64::MIN / 4 } else { i64::MAX / 4 }).clamp(i64::MIN / 4, i64::MAX / 4);
        let all = format!("{int}{frac}");
        let lead = all.trim_start_matches('0');
        let digits = lead.trim_end_matches('0');
        let exp = e - frac.len() as i64 + (lead.len() - digits.len()) as i64;
        Some(if digits.is_empty() { Dec { neg: false, digits: String::new(), exp: 0 } } else { Dec { neg, digits: digits.into(), exp } })
    }

    /// The whole number this is, if it is one.
    pub fn int(&self) -> Option<i64> {
        (self.exp >= 0 && self.exp < 20).then(|| format!("{}{}{}", if self.neg { "-" } else { "" }, if self.digits.is_empty() { "0" } else { &self.digits }, "0".repeat(self.exp as usize)).parse().ok())?
    }

    /// The one spelling of this number.
    fn one_spelling(&self) -> String {
        format!("{}{}e{}", if self.neg { "-" } else { "" }, if self.digits.is_empty() { "0" } else { &self.digits }, self.exp)
    }
}
