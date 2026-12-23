//! Salaries stated by job listings. Only clear annual amounts with a currency are read; hourly,
//! daily, weekly, monthly or quarterly pay (a period word in the sentence around the amount), small amounts without a
//! per-year word, and amounts without a currency (or in a dollar we don't compare) are left unknown (an unknown salary never excludes a
//! listing, see `matching::filter`).

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// An annual salary range as the listing states it (min == max for a single figure).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Salary {
    pub min: u64,
    pub max: u64,
    /// ISO 4217 code, e.g. "USD".
    pub currency: String,
}

/// Currencies the salary floor can be set in (and that listings are read in).
pub const CURRENCIES: &[&str] = &["USD", "EUR", "GBP", "INR", "CAD", "AUD", "SGD", "CHF"];

/// Other ISO 4217 codes listings use. Pay in one of them is never compared (it stays unknown).
const OTHER_CODES: &[&str] = &[
    "NZD", "HKD", "MXN", "JPY", "CNY", "RMB", "BRL", "ARS", "CLP", "COP", "PEN", "ZAR", "SEK", "NOK", "DKK", "ISK", "PLN", "CZK", "HUF", "RON",
    "BGN", "TRY", "RUB", "UAH", "ILS", "AED", "SAR", "QAR", "KWD", "EGP", "NGN", "KES", "GHS", "PKR", "BDT", "LKR", "NPR", "MYR", "IDR", "PHP",
    "THB", "VND", "KRW", "TWD",
];

/// Above this an "annual salary" is a parsing accident, not pay.
const MAX_ANNUAL: f64 = 1_000_000_000.0;
/// Below this an amount is hourly, monthly or not pay at all.
const MIN_ANNUAL: f64 = 1_000.0;

/// Below this top-of-range figure an amount is far more likely monthly pay than a year's salary,
/// so it only counts as annual when a per-year word follows it.
fn plausible_annual_max(currency: &str) -> f64 {
    match currency {
        "INR" => 200_000.0,
        _ => 12_000.0,
    }
}

fn re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        // Letters before "$" (C$, AU$, HK$, R$ ...) are part of the currency, never a bare USD, and so
        // is an upper-case code with a space ("CAD $", "NZD $"; `code` decides whether it is one).
        let cur = r"(?:(?-i:\b[A-Z]{3} ?\$)|\b[a-z]{1,3}\$|\$|€|£|₹|\b(?:usd|eur|gbp|inr|cad|aud|sgd|chf)\b|\brs\.?)";
        // A unit on the first figure of a range ("₹25 LPA - ₹35 LPA", "120k USD - 150k USD", "$120k/yr - ...").
        // Up to two units, or a short word in parentheses ("₹25 LPA (fixed) - ₹35 LPA").
        let unit = r"(?:(?P<la>\blpa\b|\blakhs?\b|\blacs?\b)|(?P<ca>\b(?:usd|eur|gbp|inr|cad|aud|sgd|chf)\b)|(?P<py>/\s*(?:yr|year|annum|jahr)\b|\bper\s+(?:year|annum)\b|\ba\s+year\b|\bp\.?\s?a\b\.?|\bannually\b|\byearly\b)|\bgross\b|\bnet\b|\bbrutto\b|\bnetto\b|\([^()\d]{1,20}\))";
        Regex::new(&format!(
            r"(?i)(?P<c1>{cur})?\s*(?P<a>\d[\d,.]*)\s*(?P<ka>k\b)?(?:(?P<u>(?:\s*{unit}){{0,2}})\s*(?:-|–|—|\bto\b)\s*(?P<c2>{cur})?\s*(?P<b>\d[\d,.]*)\s*(?P<kb>k\b)?)?\s*(?P<lpa>\blpa\b|\blakhs?\b|\blacs?\b)?\s*(?P<c3>\b(?:usd|eur|gbp|inr|cad|aud|sgd|chf)\b)?"
        ))
        .expect("salary regex")
    })
}

/// A single figure followed, past a few words, by a range separator and another figure: the
/// first end of a range whose unit the main pattern doesn't know ("$120k before tax - $150k").
fn rest_of_range() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[^\d\n;]{0,25}?(?:-|–|—|\bto\b)\s*[^\d\n]{0,6}?\d").expect("range rest regex"))
}

/// A currency as written. A bare "$" is weak (an explicit code next to it wins); a dollar we don't
/// compare (HK$, NZ$, R$ ...) makes the whole amount unknown.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Cur {
    Strong(&'static str),
    WeakUsd,
    Unknown,
}

fn code(symbol: &str) -> Cur {
    let s = symbol.trim().trim_end_matches('.').to_ascii_uppercase();
    // "CAD $" / "CAD$": an ISO code next to the dollar sign names the currency.
    if let Some(letters) = s.strip_suffix('$').map(str::trim_end).filter(|l| l.len() == 3) {
        if let Some(c) = CURRENCIES.iter().copied().find(|c| *c == letters) {
            return Cur::Strong(c);
        }
        if OTHER_CODES.contains(&letters) || !s.contains(' ') {
            return Cur::Unknown;
        }
        // "PAY $", "CTC $": a word that is not a currency code; the dollar stays a plain dollar.
        return Cur::WeakUsd;
    }
    match s.as_str() {
        "$" => Cur::WeakUsd,
        "US$" => Cur::Strong("USD"),
        "C$" | "CA$" => Cur::Strong("CAD"),
        "A$" | "AU$" => Cur::Strong("AUD"),
        "S$" | "SG$" => Cur::Strong("SGD"),
        "€" => Cur::Strong("EUR"),
        "£" => Cur::Strong("GBP"),
        "₹" | "RS" => Cur::Strong("INR"),
        other => CURRENCIES.iter().copied().find(|c| *c == other).map_or(Cur::Unknown, Cur::Strong),
    }
}

/// One currency for the whole amount, or None when it is unknown or the symbols disagree.
fn currency_of(symbols: &[&str]) -> Option<&'static str> {
    let codes: Vec<Cur> = symbols.iter().map(|s| code(s)).collect();
    if codes.contains(&Cur::Unknown) {
        return None;
    }
    let mut strong = codes.iter().filter_map(|c| if let Cur::Strong(c) = c { Some(*c) } else { None });
    match strong.next() {
        Some(first) if strong.all(|c| c == first) => Some(first),
        Some(_) => None,
        None if codes.contains(&Cur::WeakUsd) => Some("USD"),
        None => None,
    }
}

/// "120,000" / "80.000" (grouped thousands) or "120" / "120.5".
fn number(raw: &str) -> Option<f64> {
    let t = raw.trim_end_matches(['.', ',']);
    static GROUPED: OnceLock<Regex> = OnceLock::new();
    let grouped = GROUPED.get_or_init(|| Regex::new(r"^\d{1,3}(?:[.,]\d{3})+$").expect("grouped regex"));
    if grouped.is_match(t) {
        return t.replace([',', '.'], "").parse().ok();
    }
    t.replace(',', "").parse().ok()
}

// ------------------------------------------------------------------ words around an amount

/// Adverb or adjective forms that say an amount is paid per hour, day, week, month or quarter
/// wherever they stand ("(monthly)", "gross monthly", "bi-weekly", "brutto monatlich").
const PERIOD_ADJ: &[&str] =
    &["monthly", "hourly", "daily", "weekly", "biweekly", "fortnightly", "quarterly", "monatlich", "mensuel", "mensual"];
/// Short forms that only read as a period right after an amount ("pm", "p.m.", "p/m", "pcm", "/d").
/// Before an amount they are names ("Senior PM").
const PERIOD_ABBR: &[&str] = &["pm", "pcm", "ph", "pw", "pd"];
/// Nouns that are a pay period only after "per", "a", "each" ... ("per month", "/ month", "a
/// day", "im Monat"). Bare, they are about something else ("flexible hours", "day one", "Mon-Fri").
const PERIOD_NOUNS: &[&str] = &[
    "month", "months", "mo", "mos", "mth", "mths", "mnth", "mnths", "mon", "monat", "mois", "mes", "mensem", "hour", "hours", "hr", "hrs", "h", "stunde",
    "day", "days", "diem", "week", "weeks", "wk", "woche", "fortnight", "quarter", "quarters",
];
/// Words that turn a following period noun into a pay period.
const PERIOD_INTRO: &[&str] = &["per", "a", "an", "each", "every", "p", "pro", "im", "calendar", "the"];
/// Words that may sit between an amount and the word that decides what it is ("USD gross bonus").
const AFTER_FILLERS: &[&str] = &[
    "gross", "net", "brutto", "netto", "pro", "per", "a", "an", "each", "every", "fixed", "base", "salary", "approx", "usd", "eur", "gbp", "inr", "cad", "aud",
    "sgd", "chf",
];
/// Words that make a range in prose pay.
const PAY_WORDS: &[&str] = &["salary", "salaries", "compensation", "pay", "base", "ctc", "package", "annual", "annually", "annum", "yearly", "lpa", "ote", "wage", "wages", "remuneration"];
/// Per-year words after an amount ("per year", "/yr", "p.a.").
const PER_YEAR: &[&str] = &["year", "yr", "annum", "annually", "yearly", "pa", "annual", "lpa"];
/// Words that make a nearby range something other than salary.
const NOT_PAY: &[&str] = &[
    "bonus", "bonuses", "sign", "signing", "signon", "relocation", "stipend", "stipends", "equity", "budget", "funding", "raised", "raise", "grant", "grants",
    "allowance", "allowances", "reimbursement", "credit", "credits", "revenue", "award", "prize", "investment", "valuation", "options", "rsu", "rsus", "perks",
    "donation", "charity", "tips",
];
/// Punctuation kept as tokens: it separates a perk on top of an amount from the amount.
const PUNCT: &str = "+,()&;:";
/// Words that join something on top of an amount ("+ quarterly bonus", "plus monthly stipend").
const JOINERS: &[&str] = &["+", ",", "(", ")", "&", ";", ":", "plus", "and", "with", "or"];

/// Lower-case tokens with dots removed ("p.m." -> "pm"), gender markers dropped ("(m/f/d)"), a
/// slashed period joined ("p/m", "/m" -> "pm", "/d" -> "pd"), any other slash read as "per"
/// ("/ month", "brutto/Monat"), and the punctuation in `PUNCT` kept as tokens of its own.
fn tokens(s: &str) -> Vec<String> {
    static GENDER: OnceLock<Regex> = OnceLock::new();
    static SLASHED: OnceLock<Regex> = OnceLock::new();
    let gender = GENDER.get_or_init(|| Regex::new(r"\b[mfwdx]\s*/\s*[mfwdx](?:\s*/\s*[mfwdx])?\b").expect("gender marker regex"));
    let slashed = SLASHED.get_or_init(|| Regex::new(r"(?:\bp)?\s*/\s*([mhdw])\b").expect("slashed period regex"));
    let s = s.to_lowercase();
    let s = gender.replace_all(&s, " ").replace('.', "");
    let s = slashed.replace_all(&s, " p$1").replace('/', " per ");
    let mut out = Vec::new();
    let mut word = String::new();
    for c in s.chars() {
        if c.is_alphanumeric() {
            word.push(c);
            continue;
        }
        if !word.is_empty() {
            out.push(std::mem::take(&mut word));
        }
        if PUNCT.contains(c) {
            out.push(c.to_string());
        }
    }
    if !word.is_empty() {
        out.push(word);
    }
    out
}

/// The words of `s` (`tokens` without the punctuation).
fn words(s: &str) -> Vec<String> {
    tokens(s).into_iter().filter(|t| t.chars().next().is_some_and(char::is_alphanumeric)).collect()
}

fn is_number(w: &str) -> bool {
    w.starts_with(|c: char| c.is_ascii_digit())
}

fn is_noun(w: &str) -> bool {
    PERIOD_NOUNS.contains(&w)
}

/// A number that counts periods ("40h", "40 hours", "two office days"): the unit is glued to it or
/// one of the next two words.
fn counts_periods(ts: &[String], i: usize) -> bool {
    let unit = ts[i].trim_start_matches(|c: char| c.is_ascii_digit());
    is_noun(unit) || ts[i + 1..].iter().take(2).any(|t| is_noun(t))
}

/// Whether the token at `i` reads as a pay period: an adverb form ("monthly"), a short form right
/// after the amount ("pm"), or a noun after "per", "a", "each" ... that is not the rate of a counted
/// period ("40 hours a week").
fn reads_as_period(ts: &[String], i: usize, after: bool) -> bool {
    let w = ts[i].as_str();
    if PERIOD_ADJ.contains(&w) || (after && PERIOD_ABBR.contains(&w)) {
        return true;
    }
    if !is_noun(w) || i == 0 || !PERIOD_INTRO.contains(&ts[i - 1].as_str()) {
        return false;
    }
    let counted = ts[..i - 1].iter().rev().take(3).take_while(|t| !JOINERS.contains(&t.as_str())).any(|t| is_number(t));
    !counted
}

/// Whether the words after a period word make it describe a perk ("quarterly bonus", "monthly
/// home-office stipend") rather than the amount. A joiner or punctuation first ("monthly, bonus",
/// "monthly plus bonus") leaves it the amount's period.
fn names_a_perk(ts: &[String], i: usize) -> bool {
    for t in ts[i + 1..].iter().take(3) {
        if JOINERS.contains(&t.as_str()) || PAY_WORDS.contains(&t.as_str()) {
            return false;
        }
        if NOT_PAY.contains(&t.as_str()) {
            return true;
        }
    }
    false
}

/// Above this top figure a period word can't make an amount periodic pay: "£60,000 - £75,000, paid
/// monthly" is a year's salary paid monthly.
fn period_ceiling(currency: &str) -> f64 {
    match currency {
        "INR" => 1_000_000.0,
        _ => 40_000.0,
    }
}

/// Whether the words around an amount say it is paid per hour, day, week, month or quarter. After
/// it: a period word anywhere in the sentence, up to a per-year word (which keeps it annual) or a
/// number that starts another fact; a period word that names a perk ("+ quarterly bonus") doesn't
/// count, and neither does a per-year word that names one ("+ annual bonus"). Before it: a period
/// word up to a per-year word, or up to a pay word and the few words in front of it ("Monthly
/// in-hand salary:", but not "monthly 1:1s and a salary of").
fn per_period(before: &[String], after: &[String]) -> bool {
    let mut i = 0;
    while i < after.len() {
        let w = after[i].as_str();
        if PER_YEAR.contains(&w) && !names_a_perk(after, i) {
            return false;
        }
        if is_number(w) {
            if !counts_periods(after, i) {
                break;
            }
        } else if reads_as_period(after, i, true) && !names_a_perk(after, i) {
            return true;
        }
        i += 1;
    }
    let mut left = usize::MAX;
    for (i, w) in before.iter().enumerate().rev() {
        if left == 0 || PER_YEAR.contains(&w.as_str()) {
            break;
        }
        if reads_as_period(before, i, false) {
            return true;
        }
        if PAY_WORDS.contains(&w.as_str()) && left == usize::MAX {
            left = 3;
            continue;
        }
        if left != usize::MAX && !PUNCT.contains(w.as_str()) {
            left -= 1;
        }
    }
    false
}

/// Up to `n` characters after `end`, cut at the end of the sentence.
fn after_window(text: &str, end: usize, n: usize) -> String {
    // "$160,000. Monthly offsites": the amount took the full stop, so the sentence is over.
    let head = &text[..end];
    let stop = head.trim_end().ends_with('.') && (head.trim_end().len() < head.len() || text[end..].chars().next().is_none_or(char::is_whitespace));
    if stop {
        return String::new();
    }
    let w: String = text[end..].chars().take(n).collect();
    let cut = [". ", ";", "\n", "! ", "? "].iter().filter_map(|b| w.find(b).map(|i| i + 1)).min().unwrap_or(w.len());
    w[..cut.min(w.len())].to_string()
}

/// Up to `n` characters before `start`, from the start of the sentence.
fn before_window(text: &str, start: usize, n: usize) -> String {
    let w: String = text[..start].chars().rev().take(n).collect::<Vec<_>>().into_iter().rev().collect();
    let cut = [". ", ";", "\n", "! ", "? "].iter().filter_map(|b| w.rfind(b).map(|i| i + b.len())).max().unwrap_or(0);
    w[cut..].to_string()
}

/// A currency named near an amount, outside the amount itself.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Named {
    /// An ISO code we compare ("(AUD)", "per annum AUD", "cad $").
    Code(&'static str),
    /// A currency named in words ("Canadian dollars"); it only refines a bare "$".
    Word(&'static str),
    /// A currency we don't compare ("(NZD)", "in NZD", "NZ").
    Other,
}

/// Three-letter codes that are also everyday or tech words ("PHP", "try", "pen"); they never name
/// the currency unless they are written right against the amount.
const AMBIGUOUS_CODES: &[&str] = &["TRY", "PEN", "PHP", "COP", "RUB"];

/// What a word says about the currency, if anything.
fn named(word: &str) -> Option<Named> {
    let up = word.to_ascii_uppercase();
    if word.len() == 3 && !AMBIGUOUS_CODES.contains(&up.as_str()) {
        if let Some(c) = CURRENCIES.iter().copied().find(|c| *c == up) {
            return Some(Named::Code(c));
        }
        if OTHER_CODES.contains(&up.as_str()) {
            return Some(Named::Other);
        }
    }
    match up.as_str() {
        "CANADIAN" => Some(Named::Word("CAD")),
        "AUSTRALIAN" => Some(Named::Word("AUD")),
        "SINGAPORE" | "SINGAPOREAN" => Some(Named::Word("SGD")),
        "NZ" | "ZEALAND" | "HK" | "KONG" => Some(Named::Other),
        _ => None,
    }
}

/// The currency named after an amount in the rest of its sentence, past units, parentheses and
/// perks ("(AUD)", "per annum AUD", "/yr AUD", "+ super (AUD)", "in NZD", "Canadian dollars"). It
/// stops at another number (a code right before one belongs to that amount: "+ EUR 2,000 budget").
fn named_after(after: &str) -> Option<Named> {
    let ws: Vec<&str> = after.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    for (i, w) in ws.iter().enumerate() {
        if is_number(w) {
            return None;
        }
        if let Some(n) = named(w) {
            if ws.get(i + 1).is_some_and(|n| is_number(n)) {
                return None;
            }
            return Some(n);
        }
    }
    None
}

/// The currency code written right before an amount's "$" ("cad $120k", "nzd $100k").
fn named_before(before: &str) -> Option<Named> {
    let t = before.trim_end();
    if t.len() == before.len() {
        return None;
    }
    // Start after the last non-alphanumeric character, by its full UTF-8 width ("— $120k").
    let start = t.char_indices().rev().find(|(_, c)| !c.is_alphanumeric()).map_or(0, |(i, c)| i + c.len_utf8());
    let w = &t[start..];
    named(w).filter(|n| !matches!(n, Named::Word(_)))
}

/// The first word after the amount that is not a filler.
fn first_after(after: &[String]) -> Option<&str> {
    after.iter().map(String::as_str).find(|w| !AFTER_FILLERS.contains(w))
}

/// A salary found in text: the amounts, whether it was a range, and the words around it.
struct Found {
    salary: Salary,
    range: bool,
    before: Vec<String>,
    after: Vec<String>,
    /// A bonus, equity ... word names the amount itself ("$15k - $25k annual bonus").
    perk_named: bool,
}

/// Words that may sit between an amount and the perk it names ("annual", "one-time", "in", "worth of").
const PERK_MODIFIERS: &[&str] = &[
    "annual", "annually", "yearly", "one", "time", "onetime", "in", "of", "worth", "target", "cash", "performance", "usd", "eur", "gbp", "inr", "cad",
    "aud", "sgd", "chf",
];

/// Whether a bonus, equity ... word names the amount itself: past `PERK_MODIFIERS`, within the
/// next three words ("$1,000 - $2,000 annual learning budget", "yearly home office budget"). A
/// joiner ("+", ",", "(", "plus", "and") or a pay word ("base", "salary") first makes the perk
/// something on top of the amount, not the amount itself.
fn perk_names_amount(after: &str) -> bool {
    tokens(after)
        .iter()
        .map(String::as_str)
        .skip_while(|t| PERK_MODIFIERS.contains(t))
        .take(3)
        .take_while(|t| !JOINERS.contains(t) && !PAY_WORDS.contains(t))
        .any(|t| NOT_PAY.contains(&t))
}

/// Pay words that say "salary" on their own; "annual" or "package" alone may be about a perk.
fn strong_pay_word(w: &str) -> bool {
    PAY_WORDS.contains(&w) && !PERK_MODIFIERS.contains(&w) && !matches!(w, "annum" | "lpa" | "package")
}

fn salaries(text: &str) -> impl Iterator<Item = Found> + '_ {
    // The end of a range that couldn't be read as one; its second figure is skipped too.
    let mut skip_to = 0;
    re().captures_iter(text).filter_map(move |c| {
        let (start, end) = (c.get(0)?.start(), c.get(0)?.end());
        if start < skip_to {
            return None;
        }
        if c.name("b").is_none() {
            if let Some(m) = rest_of_range().find(&text[end..]) {
                // Never the lower figure alone: the range is unknown.
                skip_to = end + m.end();
                return None;
            }
        }
        let before_text = before_window(text, start, 60);
        let before = words(&before_text);
        let after_text = after_window(text, end, 32);
        let after = words(&after_text);
        // "$180,000, equity": the amount took the comma that puts the perk on top of it.
        let comma = text[..end].trim_end().ends_with(',');
        let perk_named = !comma && perk_names_amount(&after_text);
        let symbols: Vec<&str> = [c.name("c1"), c.name("ca"), c.name("c2"), c.name("c3")].into_iter().flatten().map(|m| m.as_str()).collect();
        let mut currency = currency_of(&symbols)?;
        let period_after = after_window(text, end, 120);
        let bare_dollar = symbols.iter().all(|s| s.trim() == "$");
        let before_code = if c.name("c1").is_some_and(|m| m.as_str() == "$") { named_before(&text[..start]) } else { None };
        // "$90k - $110k (NZD)", "per annum AUD", "cad $120k": a code near the amount names its
        // currency; one we don't compare, or one that disagrees with a symbol, makes it unknown.
        for n in [before_code, named_after(&period_after)].into_iter().flatten() {
            match n {
                Named::Other => return None,
                Named::Code(code) if bare_dollar => currency = code,
                Named::Code(code) if code != currency => return None,
                Named::Code(_) => {}
                Named::Word(code) if bare_dollar => currency = code,
                Named::Word(_) => {}
            }
        }
        let a = number(c.name("a")?.as_str())?;
        let b = c.name("b").and_then(|m| number(m.as_str()));
        let lpa = c.name("lpa").is_some() || c.name("la").is_some();
        let (ka, kb) = (c.name("ka").is_some(), c.name("kb").is_some());
        let scale = |v: f64, k: bool| if lpa { v * 100_000.0 } else if k { v * 1_000.0 } else { v };
        let (mut lo, mut hi) = match b {
            // "$120-150k": the k belongs to both ends.
            Some(b) => (scale(a, ka || (kb && a < 1_000.0)), scale(b, kb)),
            None => (scale(a, ka), scale(a, ka)),
        };
        if lo > hi {
            std::mem::swap(&mut lo, &mut hi);
        }
        if lo < MIN_ANNUAL || hi > MAX_ANNUAL {
            return None;
        }
        // Pay per hour, day, week, month or quarter is never compared with an annual floor. The
        // whole sentence after the amount counts ("inclusive of all allowances per month").
        // A period unit on the first figure ("₹2,50,000 (monthly) - ₹3,00,000") counts too.
        let unit_period = c.name("u").is_some_and(|u| per_period(&[], &tokens(u.as_str())));
        if hi <= period_ceiling(currency) && (unit_period || per_period(&tokens(&before_text), &tokens(&period_after))) {
            return None;
        }
        let per_year = lpa || c.name("py").is_some() || after.iter().any(|w| PER_YEAR.contains(&w.as_str()));
        if hi < plausible_annual_max(currency) && !per_year {
            return None;
        }
        Some(Found { salary: Salary { min: lo.round() as u64, max: hi.round() as u64, currency: currency.to_string() }, range: b.is_some(), before, after, perk_named })
    })
}

/// A source's dedicated salary field (e.g. Remotive's `salary`): a single figure or a range.
pub fn parse_salary_field(text: &str) -> Option<Salary> {
    salaries(text).map(|f| f.salary).next()
}

/// Whether the words around a range say it is salary: the nearest decisive word before it is a pay
/// word, or a pay or per-year word follows it. A bonus, equity, budget ... word before it (or right
/// before its pay word: "Relocation package of"), or one that names the range itself ("$15k - $25k
/// annual bonus"), means it is not. A perk after a range that a pay word introduced is on top of
/// the salary ("Salary: $140k - $170k + equity").
fn says_pay(f: &Found) -> bool {
    if f.perk_named {
        return false;
    }
    let mut before_pay = None;
    let before: Vec<&str> = f.before.iter().map(String::as_str).collect();
    for (i, w) in before.iter().enumerate().rev() {
        if NOT_PAY.contains(w) {
            return false;
        }
        if PAY_WORDS.contains(w) {
            if i > 0 && NOT_PAY.contains(&before[i - 1]) {
                return false;
            }
            before_pay = Some(*w);
            break;
        }
    }
    // A small range ("$3,000 - $5,000 annual ...") is a year's salary only when a strong pay word
    // ("salary", "CTC", "pay") introduces it.
    if (f.salary.max as f64) < plausible_annual_max(&f.salary.currency) {
        return before_pay.is_some_and(strong_pay_word);
    }
    if before_pay.is_some() {
        return true;
    }
    if first_after(&f.after).is_some_and(|w| NOT_PAY.contains(&w)) {
        return false;
    }
    f.after.iter().map(String::as_str).take_while(|w| !NOT_PAY.contains(w)).any(|w| PAY_WORDS.contains(&w) || PER_YEAR.contains(&w))
}

/// A salary inside free text (a description). Only a range next to a pay word counts: a lone
/// amount, or a range about a bonus, equity, a budget or funding, is not pay. Unread salaries stay
/// unknown, and an unknown salary never hides a listing.
pub fn salary_in_text(text: &str) -> Option<Salary> {
    salaries(text).find(|f| f.range && says_pay(f)).map(|f| f.salary)
}
