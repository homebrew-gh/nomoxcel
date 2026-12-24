//! Exact numbers, for dollars and for shares of sats (SCHEMA §1.2). Values keep every digit they were written with; sums and shares
//! are ratios of whole numbers, and are rounded only when shown.

use num_bigint::BigInt;
use num_rational::BigRational;
use num_traits::{Signed, Zero};
use std::iter::Sum;
use std::ops::{Add, Div, Mul, Sub};

/// Digits allowed before and after the point.
const MAX_WHOLE: usize = 15;
const MAX_DECIMALS: usize = 30;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Exact(BigRational);

impl Exact {
    pub fn zero() -> Self {
        Exact(BigRational::zero())
    }

    /// Reads a decimal as JSON writes numbers (`12`, `-0.5`, `1.5e-7`). `None` for anything else, or
    /// for more digits than a column holds.
    pub fn parse(text: &str) -> Option<Self> {
        let (digits, scale) = split(text)?;
        let n: BigInt = digits.parse().ok()?;
        Some(Exact(BigRational::new(n, BigInt::from(10).pow(scale))))
    }

    /// The same value as a plain decimal, with an exponent written out and nothing else changed.
    pub fn plain(text: &str) -> Option<String> {
        let (digits, scale) = split(text)?;
        let (sign, digits) = match digits.strip_prefix('-') {
            Some(d) => ("-", d),
            None => ("", digits.as_str()),
        };
        let scale = scale as usize;
        let padded = format!("{digits:0>width$}", width = scale + 1);
        let (whole, part) = padded.split_at(padded.len() - scale);
        let whole = whole.trim_start_matches('0');
        let whole = if whole.is_empty() { "0" } else { whole };
        Some(if part.is_empty() {
            format!("{sign}{whole}")
        } else {
            format!("{sign}{whole}.{part}")
        })
    }

    pub fn is_positive(&self) -> bool {
        self.0.is_positive()
    }

    /// Rounded to `places` decimals, halves away from zero.
    pub fn rounded(&self, places: u32) -> String {
        let scaled = &self.0 * BigRational::from(BigInt::from(10).pow(places));
        let n = scaled.round().to_integer();
        let sign = if n.is_negative() { "-" } else { "" };
        let digits = format!(
            "{:0>width$}",
            n.abs().to_string(),
            width = places as usize + 1
        );
        let (whole, part) = digits.split_at(digits.len() - places as usize);
        if part.is_empty() {
            format!("{sign}{whole}")
        } else {
            format!("{sign}{whole}.{part}")
        }
    }

    /// As a column keeps it: to 30 decimals, without the zeros at the end.
    pub fn stored(&self) -> String {
        let text = self.rounded(MAX_DECIMALS as u32);
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    }

    /// This times `part / whole`; zero when `whole` is.
    pub fn share(&self, part: u64, whole: u64) -> Self {
        if whole == 0 {
            return Exact::zero();
        }
        Exact(&self.0 * BigRational::new(part.into(), whole.into()))
    }

    /// This divided by another; zero when that is.
    pub fn over(&self, o: &Exact) -> Self {
        if o.0.is_zero() {
            return Exact::zero();
        }
        Exact(&self.0 / &o.0)
    }

    pub fn abs(&self) -> Self {
        Exact(self.0.abs())
    }
}

/// Whole digits (with a sign) and how many of them are decimals.
fn split(text: &str) -> Option<(String, u32)> {
    let (sign, rest) = match text.strip_prefix('-') {
        Some(r) => ("-", r),
        None => ("", text),
    };
    let (mantissa, exponent) = match rest.split_once(['e', 'E']) {
        Some((m, e)) => (m, e.parse::<i32>().ok().filter(|e| e.abs() <= 60)?),
        None => (rest, 0),
    };
    let (whole, part) = match mantissa.split_once('.') {
        Some((w, p)) if !p.is_empty() => (w, p),
        Some(_) => return None,
        None => (mantissa, ""),
    };
    let all_digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty() || !all_digits(whole) || !all_digits(part) {
        return None;
    }
    let mut digits = format!("{whole}{part}");
    let mut scale = part.len() as i32 - exponent;
    if scale < 0 {
        digits.push_str(&"0".repeat(-scale as usize));
        scale = 0;
    }
    let scale = scale as usize;
    let significant = digits.trim_start_matches('0').len();
    if scale > MAX_DECIMALS || significant.saturating_sub(scale) > MAX_WHOLE {
        return None;
    }
    Some((format!("{sign}{digits}"), scale as u32))
}

impl From<u64> for Exact {
    fn from(n: u64) -> Exact {
        Exact(BigRational::from(BigInt::from(n)))
    }
}
impl Add for Exact {
    type Output = Exact;
    fn add(self, o: Exact) -> Exact {
        Exact(self.0 + o.0)
    }
}
impl Sub for Exact {
    type Output = Exact;
    fn sub(self, o: Exact) -> Exact {
        Exact(self.0 - o.0)
    }
}
impl Mul<u64> for Exact {
    type Output = Exact;
    fn mul(self, n: u64) -> Exact {
        Exact(self.0 * BigInt::from(n))
    }
}
impl Div<u64> for Exact {
    type Output = Exact;
    /// Panics on zero, as whole numbers do.
    fn div(self, n: u64) -> Exact {
        Exact(self.0 / BigInt::from(n))
    }
}
impl Sum for Exact {
    fn sum<I: Iterator<Item = Exact>>(it: I) -> Exact {
        it.fold(Exact::zero(), Add::add)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_every_digit() {
        for (text, plain) in [
            ("0", "0"),
            ("40000", "40000"),
            ("43210.123456789012", "43210.123456789012"),
            ("0.10", "0.10"),
            ("-12.5", "-12.5"),
            ("1.5e-7", "0.00000015"),
            ("1.25E3", "1250"),
            ("007.5", "7.5"),
        ] {
            assert_eq!(Exact::plain(text).as_deref(), Some(plain), "{text}");
            assert_eq!(Exact::parse(text), Exact::parse(plain), "{text}");
        }
    }

    #[test]
    fn refuses_what_is_not_a_decimal() {
        for text in [
            "", "-", ".5", "5.", "1,000", " 1", "1 ", "+1", "NaN", "Infinity", "1e", "1e999",
            "0x10", "1.2.3", "--1",
        ] {
            assert_eq!(Exact::parse(text), None, "{text:?}");
        }
        assert!(Exact::parse(&"9".repeat(15)).is_some());
        assert!(Exact::parse(&"9".repeat(16)).is_none());
        assert!(Exact::parse(&format!("0.{}", "1".repeat(30))).is_some());
        assert!(Exact::parse(&format!("0.{}", "1".repeat(31))).is_none());
    }

    #[test]
    fn stores_thirty_decimals_at_most() {
        for (text, stored) in [("0", "0"), ("100", "100"), ("12.50", "12.5"), ("-0.10", "-0.1")] {
            assert_eq!(Exact::parse(text).unwrap().stored(), stored);
        }
        let third = Exact::parse("1").unwrap() / 3;
        assert_eq!(third.stored(), format!("0.{}", "3".repeat(30)));
    }

    #[test]
    fn rounds_only_when_asked() {
        let third = Exact::parse("100").unwrap() / 3;
        assert_eq!(third.clone() * 3, Exact::parse("100").unwrap());
        assert_eq!(third.rounded(2), "33.33");
        assert_eq!(Exact::parse("0.005").unwrap().rounded(2), "0.01");
        assert_eq!(Exact::parse("-0.005").unwrap().rounded(2), "-0.01");
        assert_eq!(Exact::parse("-0.004").unwrap().rounded(2), "0.00");
        assert_eq!(Exact::parse("1234.5").unwrap().rounded(0), "1235");
    }
}
