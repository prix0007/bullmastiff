//! Salary text with multi-byte characters around the amount must never panic (round 14, c2-1).

use resume::jobs::salary::salary_in_text;

#[test]
fn an_em_dash_before_the_dollar_amount_does_not_panic() {
    // named_before() sliced one byte after the em dash, inside the character.
    let s = salary_in_text("Compensation — $120,000 - $150,000 per year");
    assert!(s.is_some(), "the range is still read");
}

#[test]
fn curly_quotes_and_other_multibyte_characters_before_an_amount_do_not_panic() {
    for text in [
        "Pay \u{201c} $95k a year",
        "Salary\u{a0}\u{2014} $140k",
        "Gehalt € — $100k-$120k",
        "報酬 — $130k",
    ] {
        let _ = salary_in_text(text);
    }
}
