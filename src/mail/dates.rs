//! Interview dates and last dates (deadlines) named in an application email
//! (pipeline-card-details D1), read by rules while the body is at hand: bodies are never stored.
//!
//! A wrong deadline is worse than a missing one, so a date needs a cue in its own sentence, a
//! numeric date whose day and month cannot be told apart is left out, and what the company promises
//! to do ("we will reply within 5 days") is never the user's deadline.

use super::tracking::{clip, mask_contacts, ymd, MailKind, DAY_MS};
use crate::jobs::index::days_from_civil;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

/// The longest quote kept with a date.
pub const MAX_QUOTE: usize = 160;
/// Dates kept per email.
pub const MAX_DATES: usize = 6;
/// A date further ahead than this is not about this application.
const MAX_AHEAD_DAYS: i64 = 300;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DateKind {
    Interview,
    /// A time the company offers or asks about, not settled yet.
    Proposed,
    Deadline,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailDate {
    pub kind: DateKind,
    /// "2026-12-22".
    pub day: String,
    /// "10:30" (24-hour, as written: no time zone conversion).
    pub time: Option<String>,
    /// "IST", when the email names one.
    pub zone: Option<String>,
    /// Counted from the email ("within 48 hours", "by Friday"), so it may be a day off.
    pub approx: bool,
    /// The sentence it came from, masked.
    pub quote: String,
}

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("valid regex"))
}

macro_rules! rx {
    ($pat:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        re(&R, $pat)
    }};
}

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

fn month(s: &str) -> Option<u32> {
    let p = s.to_lowercase();
    MONTHS.iter().position(|m| p.starts_with(m)).map(|i| i as u32 + 1)
}

/// The day number of a real calendar date.
fn day_no(y: i64, m: u32, d: u32) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let n = days_from_civil(y, m, d);
    (iso(n)? == format!("{y:04}-{m:02}-{d:02}")).then_some(n)
}

fn iso(day: i64) -> Option<String> {
    Some(ymd(u64::try_from(day).ok()?.checked_mul(DAY_MS)?))
}

/// The text as sentences: wrapped lines joined, a label line joined with its value.
fn sentences(subject: &str, body: &str) -> Vec<String> {
    let mut blocks: Vec<String> = vec![subject.trim().to_string()];
    let mut cur = String::new();
    let mut last_len = 0;
    for line in body.lines() {
        let l = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if l.is_empty() {
            // A label alone keeps waiting for its value ("Date:" in a table cell).
            if !cur.ends_with(':') && !cur.is_empty() {
                blocks.push(std::mem::take(&mut cur));
            }
            continue;
        }
        if !cur.is_empty() && !cur.ends_with(':') && last_len < 55 {
            blocks.push(std::mem::take(&mut cur));
        }
        if !cur.is_empty() {
            cur.push(' ');
        }
        cur.push_str(&l);
        last_len = l.chars().count();
    }
    blocks.push(cur);
    let mut out = vec![];
    for b in blocks {
        let mut start = 0;
        for m in rx!(r"[.!?]\s+").find_iter(&b) {
            let word = b[start..m.start()].rsplit(|c: char| c.is_whitespace()).next().unwrap_or("").to_lowercase();
            let next_upper = b[m.end()..].chars().next().is_some_and(char::is_uppercase);
            let abbr = (word.len() <= 4 && month(&word).is_some()) || matches!(word.as_str(), "a.m" | "p.m" | "mr" | "ms" | "mrs" | "dr" | "no" | "approx");
            if next_upper && !abbr {
                out.push(b[start..=m.start()].trim().to_string());
                start = m.end();
            }
        }
        out.push(b[start..].trim().to_string());
    }
    out.retain(|s| !s.is_empty());
    out
}

struct Found {
    start: usize,
    end: usize,
    /// -1: a date that was refused; it still takes its place in the sentence.
    day: i64,
    approx: bool,
    /// "within 3 days": a deadline on its own words.
    within: bool,
}

const MON: &str = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

/// "Round 2 may include an interview": a lower-case "may" without a year is the verb, not the month.
fn verb_may(word: &str, year: bool) -> bool {
    word == "may" && !year
}

/// Dates judged per sentence: a body of nothing but dates must not hold up the check.
const MAX_PER_SENTENCE: usize = 12;

/// Every date in a sentence, in order.
fn find(s: &str, today: i64) -> Vec<Found> {
    static DMY: OnceLock<Regex> = OnceLock::new();
    static MDY: OnceLock<Regex> = OnceLock::new();
    let mut v: Vec<Found> = vec![];
    let ok = |n: i64| (today..=today + MAX_AHEAD_DAYS).contains(&n);
    // Without a year: the first such day from the email on.
    let this_year: i64 = iso(today).and_then(|d| d[..4].parse().ok()).unwrap_or(1970);
    let resolve = |y: Option<i64>, m: u32, d: u32| match y {
        Some(y) => day_no(y, m, d).filter(|n| ok(*n)),
        None => [this_year, this_year + 1].iter().filter_map(|y| day_no(*y, m, d)).find(|n| ok(*n)),
    };
    let mut add = |start: usize, end: usize, day: Option<i64>, approx: bool, within: bool| {
        if !v.iter().any(|f: &Found| start < f.end && f.start < end) {
            v.push(Found { start, end, day: day.unwrap_or(-1), approx, within });
        }
    };
    for c in rx!(r"\b(20\d\d)-(\d{2})-(\d{2})").captures_iter(s) {
        let m = c.get(0).unwrap();
        add(m.start(), m.end(), resolve(c[1].parse().ok(), c[2].parse().unwrap_or(0), c[3].parse().unwrap_or(0)), false, false);
    }
    for c in re(&DMY, &format!(r"(?i)\b(\d{{1,2}})(?:st|nd|rd|th)?(?:\s+of)?[\s\-/.]+{MON}\b\.?(?:,?[\s\-/]+(20\d\d)\b)?")).captures_iter(s) {
        let m = c.get(0).unwrap();
        if verb_may(&c[2], c.get(3).is_some()) {
            continue;
        }
        add(m.start(), m.end(), month(&c[2]).and_then(|mo| resolve(c.get(3).and_then(|y| y.as_str().parse().ok()), mo, c[1].parse().unwrap_or(0))), false, false);
    }
    for c in re(&MDY, &format!(r"(?i)\b{MON}\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?\b(?:,?\s+(20\d\d)\b)?")).captures_iter(s) {
        let m = c.get(0).unwrap();
        if verb_may(&c[1], c.get(3).is_some()) {
            continue;
        }
        add(m.start(), m.end(), month(&c[1]).and_then(|mo| resolve(c.get(3).and_then(|y| y.as_str().parse().ok()), mo, c[2].parse().unwrap_or(0))), false, false);
    }
    for c in rx!(r"\b(\d{1,2})[/.\-](\d{1,2})[/.\-](20\d\d|\d\d)\b").captures_iter(s) {
        let m = c.get(0).unwrap();
        let (a, b): (u32, u32) = (c[1].parse().unwrap_or(0), c[2].parse().unwrap_or(0));
        let y: i64 = c[3].parse().unwrap_or(0);
        let y = if y < 100 { 2000 + y } else { y };
        let day = match (a > 12, b > 12) {
            (true, false) => resolve(Some(y), b, a),
            (false, true) => resolve(Some(y), a, b),
            (false, false) if a == b => resolve(Some(y), a, b),
            _ => None, // 03/04: which is the month?
        };
        add(m.start(), m.end(), day, false, false);
    }
    const NUM: [&str; 11] = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
    for c in rx!(r"(?i)\b(?:within|in)\s+(?:the\s+)?(?:next\s+)?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(business\s+|working\s+|calendar\s+)?(hour|day|week)s?\b").captures_iter(s) {
        let m = c.get(0).unwrap();
        let lead = m.as_str().to_lowercase();
        if !lead.starts_with("within") && !lead.contains("next") {
            continue;
        }
        let word = c[1].to_lowercase();
        let n = word.parse::<i64>().ok().or_else(|| NUM.iter().position(|w| *w == word).map(|i| i as i64)).unwrap_or(0);
        let business = c.get(2).is_some_and(|b| !b.as_str().to_lowercase().starts_with("cal"));
        let days = match c[3].to_lowercase().as_str() {
            "hour" => (n + 23) / 24,
            "week" => n * 7,
            _ if business => {
                let (mut left, mut d) = (n.min(60), 0);
                while left > 0 {
                    d += 1;
                    if !matches!((today + d + 4).rem_euclid(7), 0 | 6) {
                        left -= 1;
                    }
                }
                d
            }
            _ => n,
        };
        add(m.start(), m.end(), Some(today + days).filter(|d| ok(*d)), true, true);
    }
    let written = written_spans(s);
    for c in rx!(r"(?i)\b(next\s+)?(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)day\b").captures_iter(s) {
        let m = c.get(0).unwrap();
        // Beside a written date it is only its weekday; "next Tuesday" can mean two days.
        if c.get(1).is_some() || beside(&written, m.start(), m.end()) {
            continue;
        }
        let want = DAYS.iter().position(|d| c[2].to_lowercase().starts_with(d)).unwrap_or(0) as i64;
        let ahead = (want - (today + 4)).rem_euclid(7);
        add(m.start(), m.end(), Some(today + if ahead == 0 { 7 } else { ahead }), true, false);
    }
    for c in rx!(r"(?i)\b(tomorrow|today)\b").captures_iter(s) {
        let m = c.get(0).unwrap();
        add(m.start(), m.end(), Some(today + i64::from(m.as_str().eq_ignore_ascii_case("tomorrow"))), true, false);
    }
    v.sort_by_key(|f| f.start);
    v
}

/// Where dates are written out, so a weekday beside one is not read as a second date.
fn written_spans(s: &str) -> Vec<(usize, usize)> {
    static ANY: OnceLock<Regex> = OnceLock::new();
    re(&ANY, &format!(r"(?i)\b(?:20\d\d-\d\d-\d\d|\d{{1,2}}(?:st|nd|rd|th)?(?:\s+of)?[\s\-/.]+{MON}\b|{MON}\.?\s+\d{{1,2}}(?:st|nd|rd|th)?\b|\d{{1,2}}[/.\-]\d{{1,2}}[/.\-]\d{{2,4}})"))
        .find_iter(s)
        .map(|m| (m.start(), m.end()))
        .collect()
}

fn beside(spans: &[(usize, usize)], start: usize, end: usize) -> bool {
    spans.iter().any(|(a, b)| (*a >= end && *a - end <= 8) || (start >= *b && start - *b <= 12))
}

/// The time beside a date: "10:30 AM IST" -> ("10:30", "IST"); a range gives its start.
fn time_in(s: &str) -> Option<(String, Option<String>)> {
    let c = rx!(
        r"(?i)\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\b\.?|p\.?m\b\.?)?(?:\s*(?:-|–|—|to)\s*(\d{1,2})(?:[:.]\d{2})?\s*(a\.?m\b\.?|p\.?m\b\.?)?)?(?:\s*(?:hrs|hours))?(?:\s*\(?\s*((?-i:IST|UTC|GMT|BST|CET|CEST|EET|EEST|EST|EDT|ET|CST|CDT|CT|MST|MDT|MT|PST|PDT|PT|SGT|HKT|JST|AEST|AEDT|GST))\b)?"
    )
    .captures_iter(s)
    .find(|c| c.get(3).is_some() || c.get(5).is_some() || (c.get(2).is_some() && c[0].contains(':')))?;
    let h: u32 = c[1].parse().ok()?;
    let min: u32 = c.get(2).map_or(Some(0), |m| m.as_str().parse().ok())?;
    let pm = |i: usize| c.get(i).map(|m| m.as_str().to_lowercase().starts_with('p'));
    let half = pm(3).or_else(|| {
        // "2:00 - 3:00 PM", "11:00 - 12:30 PM": the end's half of the day, unless that runs backwards.
        let end_pm = pm(5)?;
        let end: u32 = c.get(4)?.as_str().parse().ok()?;
        Some(if h % 12 > end % 12 { !end_pm } else { end_pm })
    });
    let h = match half {
        Some(_) if !(1..=12).contains(&h) => return None,
        Some(true) => h % 12 + 12,
        Some(false) => h % 12,
        None => h,
    };
    (h < 24 && min < 60).then(|| (format!("{h:02}:{min:02}"), c.get(6).map(|z| z.as_str().to_string())))
}

/// Whether the text before a date ends in that date's own time: "at 4 PM on ", "10:30 IST, Tuesday ".
/// `on`: only with the word "on", which ties the time to the date after it, not the one before.
fn ends_in_time(s: &str, on: bool) -> bool {
    let c = rx!(r"(?i)(?::\d\d(?:\s*[ap]\.?m\b\.?)?|\d\s*[ap]\.?m\b\.?)\s*(?:hrs|hours)?[\s(,]*(?:(?-i:[A-Z]{2,4})\b)?[\s),]*(\bon\b)?[\s,]*(?:the\b|[a-z]+day\b)?[\s,]*$").captures(s);
    c.is_some_and(|c| !on || c.get(1).is_some())
}

fn last_chars(s: &str, n: usize) -> String {
    let t: Vec<char> = s.chars().collect();
    t[t.len().saturating_sub(n)..].iter().collect()
}

fn kind_of(s: &str, f: &Found, prev_end: usize, mail: MailKind) -> Option<DateKind> {
    let low = s.to_lowercase();
    let lead = last_chars(&s[prev_end..f.start], 70).to_lowercase();
    let tail: String = s[f.end..].chars().take(60).collect::<String>().to_lowercase();
    let promise = rx!(r"\b(?:we|we'll|we’ll|our (?:team|recruiters?))\b[^.]{0,40}\b(?:get back|be in touch|reach out|respond|reply|contact|review|let you know|follow up|update you|share|send|aim)\b|\bhear (?:back )?from (?:us|our)\b").is_match(&low);
    let action = rx!(r"\b(?:complete|submit|respond|reply|rsvp|confirm|book|choose|pick|select|finish|accept|sign|return|take|let us know|fill|share your|send us|schedule|apply|upload)\b").is_match(&low);
    let strong = rx!(r"\b(?:deadline|last date|last day|due (?:date|on|by|in)|due\W*$|no later than|not later than|expir\w*|closes?\b|closing date|valid (?:until|till|through|for)|on or before|open until|available until)");
    let named = rx!(r"^\W*(?:\([^)]*\)\W*)?(?:at [\w:. ]+ )?(?:is|being|as) (?:the |your |our )?(?:final |application )?(?:deadline|last date|last day|due date)\b").is_match(&tail);
    if (strong.is_match(&lead) && !promise) || named {
        return Some(DateKind::Deadline);
    }
    // Only a time, a weekday or "end of day" may stand between "by" and the date: "by video on" is no deadline.
    let by = rx!(r"\b(?:by|before|until|till)\s+(?:(?:the|end|close|of|business|day|eod|cob|midnight|noon|on|at|[a-z]+day|[\d:.]+|[ap]\.?m\b\.?|ist|utc|gmt|bst|cest|cet|e[sd]?t|c[sd]t|m[sd]t|p[sd]?t|sgt)\b[\s,.()]*|[\d:.]+\s*[ap]\.?m\.?[\s,()]*)*$").is_match(&lead);
    if f.within || by {
        return (action && !promise).then_some(DateKind::Deadline);
    }
    // What already happened, another kind of date, or an interview that no longer stands.
    if rx!(r"\b(?:applied|received|submitted|posted|sent|dated|joining|start(?:ing)? date|join us|your application (?:on|of|from))\b[^.;]{0,30}$").is_match(&lead)
        || rx!(r"\b(?:cancel\w*|called off)\b").is_match(&low)
        || (rx!(r"\b(?:moved|rescheduled|postponed|changed|shifted)\b").is_match(&low) && rx!(r"\bfrom\b[^.;]{0,20}$").is_match(&lead))
        || rx!(r"\b(?:originally|previously|instead of|rather than|not available|unavailable)\b[^.;]{0,40}$").is_match(&lead)
        || rx!(r"^[^.;]{0,20}\b(?:has been|was|is|is being|needs to be) (?:moved|rescheduled|postponed|shifted)\b").is_match(&tail)
    {
        return None;
    }
    if s[f.start..f.end].eq_ignore_ascii_case("today") {
        return None;
    }
    let about = rx!(r"\b(?:interview\w*|call|meeting|meet|chat|conversation|discussion|screening|round|slots?|scheduled|rescheduled)\b").is_match(&low);
    let label = rx!(r"^\W*(?:interview )?(?:date|when|day|date (?:and|&|/) time|schedule|slot(?: \d)?|option(?: \d)?)\s*[:\-–]").is_match(&low);
    let interview_mail = mail == MailKind::Interview && (about || label);
    if !interview_mail && !(low.contains("interview") && mail != MailKind::Offer) {
        return None;
    }
    let open = rx!(r"\b(?:availab\w*|would .{0,40}\bwork|works? for you|which (?:of|slot|time)|following (?:slots|times|options)|either|propose[ds]?|suit\w*|option|slot \d)\b").is_match(&low);
    Some(if open { DateKind::Proposed } else { DateKind::Interview })
}

/// The sentence around the date, masked. A date in digits would read as a phone number to the mask.
fn quote(s: &str, at: usize) -> String {
    let n = s[..at].chars().count();
    let from = if s.chars().count() > MAX_QUOTE { n.saturating_sub(90) } else { 0 };
    let part: String = s.chars().skip(from).collect();
    let part = if from > 0 { format!("…{}", part.split_once(' ').map_or(part.as_str(), |(_, r)| r)) } else { part };
    let kept = rx!(r"\b(20\d\d)-(\d\d)-(\d\d)\b").replace_all(&part, "$1\u{2011}$2\u{2011}$3");
    let kept = rx!(r"\b(\d{1,2})-(\d{1,2})-(20\d\d|\d\d)\b").replace_all(&kept, "$1\u{2011}$2\u{2011}$3");
    let kept = rx!(r"\b(\d{1,2})\.(\d{1,2})\.(20\d\d|\d\d)\b").replace_all(&kept, "$1\u{2024}$2\u{2024}$3");
    clip(&mask_contacts(&kept).replace('\u{2011}', "-").replace('\u{2024}', "."), MAX_QUOTE)
}

/// The dates an application email names, deadlines and interviews, at most [`MAX_DATES`].
pub fn extract(subject: &str, body: &str, received_ms: u64, kind: MailKind) -> Vec<MailDate> {
    if kind == MailKind::Rejection {
        return vec![];
    }
    let today = (received_ms / DAY_MS) as i64;
    let all = sentences(subject, body);
    let mut out: Vec<MailDate> = vec![];
    for (i, s) in all.iter().enumerate() {
        let found = find(s, today);
        let mut prev_end = 0;
        for (j, f) in found.iter().take(MAX_PER_SENTENCE).enumerate() {
            let lead_from = std::mem::replace(&mut prev_end, f.end);
            if f.day < 0 {
                continue;
            }
            let Some(k) = kind_of(s, f, lead_from, kind) else { continue };
            let Some(day) = iso(f.day) else { continue };
            let stop = found.get(j + 1).map_or(s.len(), |n| n.start);
            let (lead, after) = (&s[lead_from..f.start], &s[f.end..stop]);
            let near: String = after.chars().take(45).collect();
            // A time belongs to one date: the one it stands before ("at 3 PM on") or else the one it follows.
            let next_owns = j + 1 < found.len() && ends_in_time(after, true);
            let at = Some(lead)
                .filter(|l| ends_in_time(l, j > 0))
                .and_then(|l| time_in(&last_chars(l, 28)))
                .or_else(|| time_in(&near).filter(|_| !next_owns))
                .or_else(|| all.get(i + 1).filter(|n| n.to_lowercase().starts_with("time")).and_then(|n| time_in(n)));
            let (time, zone) = at.map_or((None, None), |(t, z)| (Some(t), z));
            let d = MailDate { kind: k, day, time, zone, approx: f.approx, quote: quote(s, f.start) };
            match out.iter_mut().find(|o| o.kind == d.kind && o.day == d.day) {
                // Said twice: the one with the time, or written out, wins.
                Some(o) if (o.time.is_none() && d.time.is_some()) || (o.approx && !d.approx) => *o = d,
                Some(_) => {}
                None => out.push(d),
            }
        }
    }
    out.sort_by(|a, b| (&a.day, &a.time).cmp(&(&b.day, &b.time)));
    out.truncate(MAX_DATES);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sat 19 Dec 2026, 09:00 UTC.
    const NOW: u64 = 20_806 * DAY_MS + 9 * 3_600_000;
    type Got = (DateKind, String, Option<String>, bool);

    fn got(kind: MailKind, body: &str) -> Vec<Got> {
        extract("", body, NOW, kind).into_iter().map(|d| (d.kind, d.day, d.time, d.approx)).collect()
    }
    fn one(kind: MailKind, body: &str) -> Got {
        let v = got(kind, body);
        assert_eq!(v.len(), 1, "{body}: {v:?}");
        v.into_iter().next().unwrap()
    }
    fn t(s: &str) -> Option<String> {
        Some(s.into())
    }

    #[test]
    fn the_test_day_is_a_saturday() {
        assert_eq!(ymd(NOW), "2026-12-19");
    }

    #[test]
    fn interview_dates_in_every_written_form() {
        for (s, day, time) in [
            ("Your interview is scheduled for Tuesday, 22 December 2026 at 10:30 AM IST.", "2026-12-22", t("10:30")),
            ("Your interview is confirmed for Dec 22nd, 2026, 2:00 - 3:00 PM.", "2026-12-22", t("14:00")),
            ("The interview will be held on 22/12/2026 from 11:00 to 12:30 PM.", "2026-12-22", t("11:00")),
            ("Interview: 2026-12-22 16:15 UTC", "2026-12-22", t("16:15")),
            ("We look forward to the call on 5 Jan.", "2027-01-05", None),
            ("Date:\n22nd Dec. 2026\nTime: 3 p.m. GMT", "2026-12-22", t("15:00")),
            ("At 4 PM on 22 December we will meet for the interview.", "2026-12-22", t("16:00")),
        ] {
            assert_eq!(one(MailKind::Interview, s), (DateKind::Interview, day.into(), time, false), "{s}");
        }
        assert_eq!(extract("", "Interview on 22 December at 10:30 AM (IST)", NOW, MailKind::Interview)[0].zone, t("IST"));
    }

    #[test]
    fn last_dates_to_act() {
        for (s, day, approx) in [
            ("The last date to submit the assessment is 24 December 2026.", "2026-12-24", false),
            ("Please complete the test by 11:59 PM on 24 Dec 2026.", "2026-12-24", false),
            ("Please complete the test by 5 p.m. on 24 Dec 2026.", "2026-12-24", false),
            ("Deadline: December 24", "2026-12-24", false),
            ("The assignment is due 24 December.", "2026-12-24", false),
            ("24 December 2026 is the deadline.", "2026-12-24", false),
            ("The link expires on 24-12-2026.", "2026-12-24", false),
            ("Please confirm your slot within 48 hours.", "2026-12-21", true),
            ("Kindly submit it within 3 business days.", "2026-12-23", true),
            ("Please reply by Wednesday.", "2026-12-23", true),
            ("Please respond by Wednesday, 23 December.", "2026-12-23", false),
            ("Let us know before tomorrow.", "2026-12-20", true),
        ] {
            let (k, d, _, a) = one(MailKind::Assessment, s);
            assert_eq!((k, d.as_str(), a), (DateKind::Deadline, day, approx), "{s}");
        }
    }

    #[test]
    fn a_deadline_and_an_interview_in_one_email() {
        let v = got(MailKind::Interview, "Your interview is on 28 December 2026 at 10:00. Please confirm by 23 December 2026.");
        assert_eq!(v, vec![(DateKind::Deadline, "2026-12-23".into(), None, false), (DateKind::Interview, "2026-12-28".into(), t("10:00"), false)]);
    }

    #[test]
    fn times_still_open_are_proposed() {
        let v = got(MailKind::Interview, "Would 22 December at 10:00 or 23 December at 15:00 work for you for an interview?");
        assert_eq!(v, vec![(DateKind::Proposed, "2026-12-22".into(), t("10:00"), false), (DateKind::Proposed, "2026-12-23".into(), t("15:00"), false)]);
    }

    #[test]
    fn a_moved_interview_keeps_only_its_new_day() {
        for s in [
            "Your interview has been rescheduled from 22 December to 28 December.",
            "Your interview, originally on 22 December, is now on 28 December.",
            "Your interview on 22 December has been moved to 28 December.",
        ] {
            assert_eq!(one(MailKind::Interview, s).1, "2026-12-28", "{s}");
        }
        assert_eq!(got(MailKind::Interview, "Your interview on 22 December has been cancelled."), vec![]);
    }

    #[test]
    fn what_is_not_the_users_date_is_left_out() {
        for s in [
            "We will get back to you within 5 business days.",
            "You will hear from us by 24 December 2026.",
            "Our team will review your application and respond by Friday.",
            "Please reply by 03/04/2027.",
            "Thank you for the application you submitted on 20 December 2026 for an interview.",
            "Please reply by 24 December 2025.",
            "Please reply by 31 February 2027.",
            "We are open 24/7 and founded in May 2010.",
            "Offices are closed on 25 December.",
            "Due to the holidays on 25 December replies are slow.",
        ] {
            assert_eq!(got(MailKind::Interview, s), vec![], "{s}");
        }
        assert_eq!(got(MailKind::Rejection, "Your interview on 22 December 2026 is cancelled."), vec![]);
    }

    #[test]
    fn the_verb_may_is_not_the_month() {
        for s in ["Round 2 may include a technical interview with the team.", "Stage 3 may be an on-site interview."] {
            assert_eq!(got(MailKind::Interview, s), vec![], "{s}");
        }
        assert_eq!(one(MailKind::Interview, "Your interview is on 2 May at 10:00.").1, "2027-05-02");
        assert_eq!(one(MailKind::Interview, "your interview is on 2 may 2027.").1, "2027-05-02");
    }

    #[test]
    fn by_video_is_not_a_deadline() {
        for s in ["Your interview will be conducted by video on 22 December, please confirm your attendance.", "The interview is by phone on 22 December, please reply to accept."] {
            assert_eq!(one(MailKind::Interview, s).0, DateKind::Interview, "{s}");
        }
        for s in ["Please reply by end of day on 22 December.", "Please confirm before 5 PM IST on Tuesday, 22 December.", "Please submit it by the 22nd of December."] {
            let v = one(MailKind::Interview, s);
            assert_eq!((v.0, v.1.as_str()), (DateKind::Deadline, "2026-12-22"), "{s}");
        }
    }

    #[test]
    fn a_time_belongs_to_one_date() {
        let times = |s: &str| got(MailKind::Interview, s).into_iter().map(|d| (d.1[8..].to_string(), d.2)).collect::<Vec<_>>();
        let d = |n: &str, at: Option<&str>| (n.to_string(), at.map(String::from));
        assert_eq!(times("Interview on 22 December at 10:00 and a follow-up on 23 December."), vec![d("22", Some("10:00")), d("23", None)]);
        assert_eq!(times("The interview is on 22 December, or at 3 PM on 23 December."), vec![d("22", None), d("23", Some("15:00"))]);
        assert_eq!(times("Interview at 10:00 on 22 December or at 15:00 on 23 December."), vec![d("22", Some("10:00")), d("23", Some("15:00"))]);
    }

    #[test]
    fn a_body_of_nothing_but_dates_is_read_quickly() {
        let start = std::time::Instant::now();
        let _ = extract("", &"interview 5 Jan ".repeat(1_250), NOW, MailKind::Interview);
        let _ = extract("", &"Interview 5 Jan. ".repeat(1_250), NOW, MailKind::Interview);
        assert!(start.elapsed().as_secs() < 10, "{:?}", start.elapsed());
    }

    #[test]
    fn the_quote_keeps_a_dotted_date_and_hides_a_passcode() {
        let d = &extract("", "Interview on 22.12.2026 at 10:00 (Passcode: aB3dE7).", NOW, MailKind::Interview)[0];
        assert!(d.quote.contains("22.12.2026") && !d.quote.contains("aB3dE7"), "{}", d.quote);
    }

    #[test]
    fn wrapped_lines_stay_one_sentence() {
        let s = "We are happy to invite you to a technical interview with our team on\n22 December 2026 at 10:30.";
        assert_eq!(one(MailKind::Interview, s).1, "2026-12-22");
    }

    #[test]
    fn the_quote_is_masked_short_and_keeps_its_date() {
        let d = &extract("", "Interview on 2026-12-22 at 10:00: join https://meet.example.com/abc or mail sam@example.com.", NOW, MailKind::Interview)[0];
        assert!(d.quote.contains("2026-12-22"), "{}", d.quote);
        assert!(!d.quote.contains("meet.example") && !d.quote.contains("sam@"), "{}", d.quote);
        let long = format!("{} the interview is on 22 December 2026 at 10:00.", "word ".repeat(100));
        let d = &extract("", &long, NOW, MailKind::Interview)[0];
        assert!(d.quote.chars().count() <= MAX_QUOTE && d.quote.contains("22 December"), "{}", d.quote);
    }

    #[test]
    fn odd_text_never_panics() {
        for s in ["é22 December", "by ", "99 December 99:99 PM interview", "interview 22 décembre", "\u{202e}by 24 Dec 2026 reply", "0 May interview"] {
            let _ = extract(s, s, NOW, MailKind::Interview);
        }
        let _ = extract("", &"by 24 Dec ".repeat(2_000), 0, MailKind::Other);
    }
}
