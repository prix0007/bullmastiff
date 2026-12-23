//! Money amounts in a user's message (harden-assistant H6): the salary-floor guard needs the
//! proposed floor to be one the user stated, written however they wrote it: "150k", "$150K",
//! "€150,000", "150000 USD", "₹15 LPA", "15 lakh", "1.5 crore", "1.2M".

use regex::Regex;
use std::sync::OnceLock;

/// One amount: its value in whole units and its currency when the text names one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Amount {
    pub value: u64,
    pub currency: Option<&'static str>,
}

fn re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?ix)
            (?P<pre>₹|\brs\.?|\binr|€|\beur|\$|\busd|£|\bgbp)?\s*
            (?P<num>\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)
            \s*(?P<unit>lpa\b|lakhs?\b|lacs?\b|crores?\b|cr\b|k\b|m\b|mn\b|million\b|thousand\b|l\b)?
            \s*(?P<post>inr\b|eur\b|usd\b|gbp\b|€|£|₹)?",
        )
        .unwrap()
    })
}

fn currency(s: &str) -> Option<&'static str> {
    match s.trim().trim_end_matches('.').to_ascii_lowercase().as_str() {
        "₹" | "rs" | "inr" => Some("INR"),
        "€" | "eur" => Some("EUR"),
        "$" | "usd" => Some("USD"),
        "£" | "gbp" => Some("GBP"),
        _ => None,
    }
}

/// Every amount in `text`, in order.
pub fn amounts(text: &str) -> Vec<Amount> {
    let mut out = vec![];
    for c in re().captures_iter(text) {
        // A number glued to a word ("abc150000", "SR-1") is an id, not an amount.
        let start = c.get(0).map_or(0, |m| m.start());
        let at = c.name("pre").map_or_else(|| c.name("num").map_or(start, |m| m.start()), |m| m.start());
        if text[..at].chars().next_back().is_some_and(|ch| ch.is_alphanumeric() || ch == '-' || ch == '_' || ch == '.') {
            continue;
        }
        let num: f64 = match c["num"].replace(',', "").parse() {
            Ok(n) => n,
            Err(_) => continue,
        };
        let unit = c.name("unit").map(|m| m.as_str().to_ascii_lowercase());
        let (mult, indian) = match unit.as_deref() {
            Some("k" | "thousand") => (1e3, false),
            Some("m" | "mn" | "million") => (1e6, false),
            Some("lpa" | "lakh" | "lakhs" | "lac" | "lacs" | "l") => (1e5, true),
            Some("crore" | "crores" | "cr") => (1e7, true),
            _ => (1.0, false),
        };
        let named = c.name("pre").and_then(|m| currency(m.as_str())).or_else(|| c.name("post").and_then(|m| currency(m.as_str())));
        let value = (num * mult).round();
        if !(0.0..=1e12).contains(&value) {
            continue;
        }
        out.push(Amount { value: value as u64, currency: named.or(indian.then_some("INR")) });
    }
    out
}

/// Whether `text` states `amount` (in whole units) as an amount in `currency` or in no named
/// currency.
pub fn floor_stated(text: &str, amount: u64, currency: &str) -> bool {
    amounts(text).iter().any(|a| a.value == amount && a.currency.is_none_or(|c| c.eq_ignore_ascii_case(currency)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_currency_word_needs_its_own_word() {
        assert_eq!(amounts("40 hours 150k"), vec![Amount { value: 40, currency: None }, Amount { value: 150_000, currency: None }]);
    }
}
