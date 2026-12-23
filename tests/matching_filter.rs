//! Stage 1 of the matching pipeline: preferences, their validation, and the hard filters
//! (`matching::filter`). Pure functions only; no store, no network.

use resume::compose::new_fact_problem;
use resume::jobs::salary::{parse_salary_field, salary_in_text, Salary};
use resume::jobsearch::Listing;
use resume::matching::filter::{apply, check, seniority_of, FilterKind};
use resume::matching::preferences::{Level, Preferences, SalaryFloor, Weights};

fn listing(title: &str, company: &str, location: &str, remote: bool) -> Listing {
    Listing {
        id: format!("{title}-{company}"),
        title: title.into(),
        company: company.into(),
        location: location.into(),
        remote,
        url: "https://example.test/job".into(),
        description: "Build React and TypeScript interfaces.".into(),
        ..Default::default()
    }
}

fn kinds(l: &Listing, p: &Preferences) -> Vec<FilterKind> {
    check(l, p).reasons.iter().map(|r| r.filter).collect()
}

// ------------------------------------------------------------------ defaults

#[test]
fn default_preferences_filter_nothing() {
    let p = Preferences::default();
    for l in [
        listing("Frontend Intern", "Learn Co", "Remote", true),
        listing("Staff Engineer", "Tokyo Co", "Tokyo (on-site)", false),
        listing("Sales Manager", "SellIt", "Munich", true),
    ] {
        let v = check(&l, &p);
        assert!(v.pass, "{} must pass with no preferences: {:?}", l.title, v.reasons);
        assert!(v.reasons.is_empty());
        assert!(v.notes.is_empty(), "no notes without preferences");
    }
}

#[test]
fn default_weights_are_valid_and_cover_eight_features() {
    let w = Weights::default();
    let all = w.as_array();
    assert_eq!(all.len(), 8);
    assert!(all.iter().all(|(_, v)| (0.0..=1.0).contains(v)));
    assert!(all.iter().map(|(_, v)| v).sum::<f64>() > 0.0);
    assert!(Preferences::default().validate().is_ok());
}

// ------------------------------------------------------------------ title words

#[test]
fn excluded_title_word_matches_whole_words_case_insensitively() {
    let p = Preferences { exclude_title_words: vec!["intern".into()], ..Default::default() };
    let v = check(&listing("Frontend Intern", "X", "Remote", true), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::TitleWord);
    assert_eq!(v.reasons[0].message, "title contains intern");
    assert!(!check(&listing("FRONTEND INTERN", "X", "Remote", true), &p).pass);
    assert!(!check(&listing("Software Engineering Intern (Frontend)", "X", "Remote", true), &p).pass);
    assert!(!check(&listing("Frontend Interns 2027", "X", "Remote", true), &p).pass, "a plural is the same word");
    assert!(check(&listing("Internal Tools Engineer", "X", "Remote", true), &p).pass);
    assert!(check(&listing("International Payments Engineer", "X", "Remote", true), &p).pass);
}

#[test]
fn excluded_title_phrases_and_symbols() {
    let p = Preferences { exclude_title_words: vec!["sales".into(), "account executive".into(), "c++".into()], ..Default::default() };
    assert!(!check(&listing("Sales Engineer, Frontend Platform", "X", "Remote", true), &p).pass);
    assert!(check(&listing("Salesforce Developer", "X", "Remote", true), &p).pass, "word boundary");
    assert!(!check(&listing("Senior Account Executive", "X", "Remote", true), &p).pass);
    assert!(check(&listing("Account Manager", "X", "Remote", true), &p).pass, "a phrase needs all its words in order");
    assert!(!check(&listing("C++ Engineer", "X", "Remote", true), &p).pass);
    assert!(check(&listing("C Engineer", "X", "Remote", true), &p).pass);
}

// ------------------------------------------------------------------ companies

#[test]
fn excluded_company_matches_whole_names() {
    let p = Preferences { exclude_companies: vec!["Quanta".into()], ..Default::default() };
    let v = check(&listing("Frontend Developer", "Quanta GmbH", "Remote", true), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Company);
    assert!(v.reasons[0].message.contains("Quanta"), "{}", v.reasons[0].message);
    assert!(!check(&listing("Frontend Developer", "quanta", "Remote", true), &p).pass);
    assert!(check(&listing("Frontend Developer", "Quantal Labs", "Remote", true), &p).pass);
}

// ------------------------------------------------------------------ location and remote

fn blr_or_remote() -> Preferences {
    Preferences { locations: vec!["Bengaluru".into()], remote_ok: true, ..Default::default() }
}

#[test]
fn location_or_remote() {
    let p = blr_or_remote();
    let v = check(&listing("Frontend Engineer, Web3", "Berlin Chain", "Berlin (on-site)", false), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Location);
    assert!(v.reasons[0].message.contains("Berlin"), "{}", v.reasons[0].message);
    assert!(check(&listing("Frontend Engineer", "Quanta", "Bengaluru, India", false), &p).pass);
    assert!(check(&listing("Frontend Engineer", "Quanta", "bengaluru", false), &p).pass);
    assert!(check(&listing("Frontend Engineer", "Quanta", "Bangalore, KA", false), &p).pass, "a known alias of the same city");
    assert!(check(&listing("Senior React Engineer", "Lumen", "Remote", true), &p).pass);
    assert!(check(&listing("Senior React Engineer", "Lumen", "Remote (APAC)", true), &p).pass);
}

#[test]
fn on_site_only_rejects_remote_roles_outside_the_locations() {
    let p = Preferences { locations: vec!["Bengaluru".into()], remote_ok: false, ..Default::default() };
    let v = check(&listing("Senior React Engineer", "Lumen", "Remote", true), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Remote);
    assert!(check(&listing("Frontend Engineer", "Grid", "Bengaluru, India", true), &p).pass, "remote but in an allowed location");
    assert!(check(&listing("Frontend Engineer", "Grid", "Bengaluru, India", false), &p).pass);
}

#[test]
fn remote_only() {
    let p = Preferences { remote_only: true, ..Default::default() };
    let v = check(&listing("Frontend Engineer", "Grid", "Bengaluru, India", false), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Remote);
    assert!(check(&listing("Frontend Engineer", "Grid", "Remote", true), &p).pass);
}

#[test]
fn remote_only_keeps_a_listing_that_states_no_location_and_notes_it() {
    // Greenhouse and Lever often leave the location empty; remote or on-site is then unknown.
    let p = Preferences { remote_only: true, ..Default::default() };
    let v = check(&listing("Frontend Engineer", "Grid", "", false), &p);
    assert!(v.pass, "an unknown place never hides a listing: {:?}", v.reasons);
    assert!(v.notes.iter().any(|n| n == "remote or on-site not stated"), "{:?}", v.notes);
    let v = check(&listing("Frontend Engineer", "Grid", "   ", false), &p);
    assert!(v.pass, "{:?}", v.reasons);
}

#[test]
fn location_agnostic_wording_counts_as_remote() {
    let p = blr_or_remote();
    for loc in ["Anywhere", "Worldwide", "Global", "Distributed", "WFH", "Work from home", "Remote-first, US hours"] {
        let v = check(&listing("Frontend Engineer", "Lumen", loc, false), &p);
        assert!(v.pass, "{loc}: {:?}", v.reasons);
    }
    let remote_only = Preferences { remote_only: true, ..Default::default() };
    assert!(check(&listing("Frontend Engineer", "Lumen", "Worldwide", false), &remote_only).pass);
    // A global company with an office is still on-site.
    let v = check(&listing("Frontend Engineer", "Lumen", "London (Global HQ)", false), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Location);
}

#[test]
fn no_locations_and_remote_ok_keeps_everything_by_place() {
    let p = Preferences { remote_ok: true, ..Default::default() };
    assert!(check(&listing("Frontend Engineer", "Tokyo Co", "Tokyo (on-site)", false), &p).pass);
}

// ------------------------------------------------------------------ seniority

#[test]
fn seniority_is_read_from_the_title() {
    assert_eq!(seniority_of("Frontend Intern"), Some(Level::Intern));
    assert_eq!(seniority_of("Junior Frontend Developer"), Some(Level::Junior));
    assert_eq!(seniority_of("Jr. React Developer"), Some(Level::Junior));
    assert_eq!(seniority_of("Senior React Engineer"), Some(Level::Senior));
    assert_eq!(seniority_of("Sr Frontend Engineer"), Some(Level::Senior));
    assert_eq!(seniority_of("Staff Frontend Engineer"), Some(Level::Staff));
    assert_eq!(seniority_of("Senior Staff Engineer"), Some(Level::Staff), "the highest level named wins");
    assert_eq!(seniority_of("Principal Engineer"), Some(Level::Principal));
    assert_eq!(seniority_of("Frontend Engineer"), None);
    assert_eq!(seniority_of("Internal Tools Engineer"), None);
}

#[test]
fn seniority_range_filters_known_levels_and_keeps_unknown_ones() {
    let p = Preferences { seniority_min: Some(Level::Mid), seniority_max: Some(Level::Senior), ..Default::default() };
    let v = check(&listing("Staff Frontend Engineer", "X", "Remote", true), &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Seniority);
    assert!(v.reasons[0].message.contains("staff"), "{}", v.reasons[0].message);
    assert!(!check(&listing("Junior Frontend Developer", "X", "Remote", true), &p).pass);
    assert!(check(&listing("Senior Frontend Engineer", "X", "Remote", true), &p).pass);
    let unknown = check(&listing("Frontend Engineer", "X", "Remote", true), &p);
    assert!(unknown.pass, "an unknown level never excludes");
    // Open-ended ranges.
    let at_least_senior = Preferences { seniority_min: Some(Level::Senior), ..Default::default() };
    assert!(check(&listing("Principal Engineer", "X", "Remote", true), &at_least_senior).pass);
    assert!(!check(&listing("Junior Engineer", "X", "Remote", true), &at_least_senior).pass);
}

// ------------------------------------------------------------------ salary

#[test]
fn salary_field_parsing() {
    let usd = |min, max| Some(Salary { min, max, currency: "USD".into() });
    assert_eq!(parse_salary_field("$120k - $150k"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("USD 120,000–150,000"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$140,000"), usd(140_000, 140_000));
    assert_eq!(parse_salary_field("€80.000 - €95.000"), Some(Salary { min: 80_000, max: 95_000, currency: "EUR".into() }));
    assert_eq!(parse_salary_field("₹25-35 LPA"), Some(Salary { min: 2_500_000, max: 3_500_000, currency: "INR".into() }));
    assert_eq!(parse_salary_field("£60k"), Some(Salary { min: 60_000, max: 60_000, currency: "GBP".into() }));
    assert_eq!(parse_salary_field("$50/hr"), None, "hourly rates are not compared");
    assert_eq!(parse_salary_field("$8,000 per month"), None, "monthly pay is not compared");
    assert_eq!(parse_salary_field("Competitive"), None);
    assert_eq!(parse_salary_field(""), None);
    assert_eq!(parse_salary_field("120k - 150k"), None, "no currency, no comparison");
}

#[test]
fn a_unit_after_the_first_figure_keeps_the_whole_range() {
    let inr = |min, max| cur(min, max, "INR");
    let usd = |min, max| cur(min, max, "USD");
    assert_eq!(parse_salary_field("₹25 LPA - ₹35 LPA"), inr(2_500_000, 3_500_000));
    assert_eq!(parse_salary_field("₹25 LPA to ₹35 LPA"), inr(2_500_000, 3_500_000));
    assert_eq!(parse_salary_field("INR 25 lakhs - 35 lakhs"), inr(2_500_000, 3_500_000));
    assert_eq!(parse_salary_field("25 LPA - 35 LPA INR"), inr(2_500_000, 3_500_000));
    assert_eq!(parse_salary_field("120k USD - 150k USD"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$120,000 USD - $150,000 USD"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$120k/yr - $150k/yr"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$120k per year - $150k per year"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("€80k gross - €95k gross"), cur(80_000, 95_000, "EUR"));
    assert_eq!(salary_in_text("CTC: ₹25 LPA - ₹35 LPA."), inr(2_500_000, 3_500_000));
    assert_eq!(parse_salary_field("€80k brutto - €95k brutto"), cur(80_000, 95_000, "EUR"));
    assert_eq!(parse_salary_field("€80k p.a. - €95k p.a."), cur(80_000, 95_000, "EUR"));
    assert_eq!(parse_salary_field("£60k pa - £75k pa"), cur(60_000, 75_000, "GBP"));
    assert_eq!(parse_salary_field("$120,000 annually - $150,000 annually"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$120k a year - $150k a year"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$120k p.a. - $150k p.a."), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("$120k annually - $150k annually"), usd(120_000, 150_000));
    assert_eq!(parse_salary_field("₹25 LPA (fixed) - ₹35 LPA"), inr(2_500_000, 3_500_000));
    // Any other words between the figures: never the lower figure alone.
    for field in ["$120k before tax - $150k before tax", "€80k (Jahresgehalt) - €95k"] {
        let s = parse_salary_field(field);
        assert!(s.as_ref().is_none_or(|s| s.min != s.max), "{field}: {s:?}");
    }
    // A period unit on either figure still makes it unknown.
    assert_eq!(parse_salary_field("$5k/mo - $7k/mo"), None);
    assert_eq!(parse_salary_field("₹2,50,000 (monthly) - ₹3,00,000"), None);
    assert_eq!(parse_salary_field("₹2,50,000 (per month) - ₹3,00,000"), None);
}

#[test]
fn salary_in_a_description_needs_a_range() {
    assert_eq!(
        salary_in_text("Great team. Salary: $130,000 - $160,000 plus equity."),
        Some(Salary { min: 130_000, max: 160_000, currency: "USD".into() })
    );
    assert_eq!(salary_in_text("We raised $5M from investors and serve 300 customers."), None);
    assert_eq!(salary_in_text("Budget is $2,000 for your home office."), None);
    // A range is only pay when the text says so: a hard filter must not act on a bonus or a budget.
    assert_eq!(salary_in_text("Perks: USD 5,000 - 10,000 signing bonus and a laptop."), None);
    assert_eq!(salary_in_text("We have raised $10,000 - $20,000 for charity."), None);
    assert_eq!(
        salary_in_text("Compensation: $120k–$150k base."),
        Some(Salary { min: 120_000, max: 150_000, currency: "USD".into() })
    );
    assert_eq!(
        salary_in_text("Pay range €70,000 - €85,000 per year"),
        Some(Salary { min: 70_000, max: 85_000, currency: "EUR".into() })
    );
    assert_eq!(salary_in_text("CTC ₹30-40 LPA"), Some(Salary { min: 3_000_000, max: 4_000_000, currency: "INR".into() }));
}

fn cur(min: u64, max: u64, currency: &str) -> Option<Salary> {
    Some(Salary { min, max, currency: currency.into() })
}

#[test]
fn monthly_or_other_period_pay_in_a_salary_field_stays_unknown() {
    for field in [
        "$4,000 - $5,000 (monthly)",
        "$4,000 - $5,000 USD gross monthly",
        "$4000-$5000 / month",
        "USD 3000-4000 per mo.",
        "USD 3000 - 4000 / month",
        "€4.000 - €5.000 brutto/Monat",
        "€4.000 - €5.000 brutto pro Monat",
        "$5,000 - $7,000 / month",
        "$4,000-$6,000 pm",
        "$5,000/mo",
        "₹50,000 - ₹80,000 p.m.",
        "£3,500 - £4,200 pcm",
        "₹60,000 - ₹90,000 per mensem",
        "$40 - $60 / hr",
        "€400 - €600 per day",
        // A word between the amount and its period, or a period written as "p/m", "/m" or "/mon".
        "$12,000 - $15,000 USD paid monthly",
        "₹1,50,000 - ₹2,50,000 in-hand monthly",
        "$13,000 - $16,000 per calendar month",
        "USD 13,000-16,000 net, paid monthly",
        "₹2,50,000 - ₹3,00,000 p/m",
        "₹2,50,000 - ₹3,00,000 (paid monthly)",
        "₹2,50,000 - ₹3,00,000 per calendar month",
        "₹2,50,000 - ₹3,00,000 /mon",
        "$15k-$20k p/m",
        "$15k-$20k/m",
        "€15.000 - €20.000 im Monat",
        "$15,000 - $20,000 bi-weekly",
        "$30,000 - $40,000 per quarter",
    ] {
        assert_eq!(parse_salary_field(field), None, "{field}");
    }
    // A per-year word that comes first keeps the amount annual.
    assert_eq!(parse_salary_field("$120k - $150k per year, paid monthly"), cur(120_000, 150_000, "USD"));
}

#[test]
fn monthly_or_other_period_pay_in_a_description_stays_unknown() {
    for text in [
        "Salary: €4,000 - €5,000 gross per month",
        "Compensation: $3,000 - $4,000 / month (contract)",
        "Monthly salary: $5,000 - $7,000.",
        "Salary: $6000-8000 p.m.",
        "Salary: €4.000 – €5.000 gross per month",
        "CTC ₹50,000 - ₹70,000 p.m.",
        "Salary $8,000 - $10,000 (monthly)",
        "Salary: £3,500 - £4,200 pcm",
        "Monthly salary: ₹80,000 - ₹1,20,000",
        "Monthly salary: $5,000 - $8,000",
        "Stipend per month: INR 25,000 - 40,000 (salary)",
        "Salary: ₹50,000 - ₹80,000 pm",
        "Salary: ₹50,000 - ₹80,000 p.m.",
        "Salary: $5,000 - $7,000 / month",
        "Salary: $5,000 - $7,000 (monthly)",
        "Hourly rate: $50 - $70.",
        "Salary: ₹1,50,000 - ₹2,50,000 in-hand per month",
        "Monthly CTC for this role: ₹1,50,000 - ₹2,50,000",
        "Salary: $13,000 - $16,000 paid monthly",
        "Monthly compensation for this position is $13,000 - $16,000",
        "CTC: ₹2,50,000 - ₹3,00,000 p/m",
        "Salary: ₹2,50,000 - ₹3,00,000 (paid monthly)",
        "Salary: INR 2,50,000 - 3,00,000 per calendar month",
        "Salary ₹2,50,000 – ₹3,50,000 /mon",
        "Salary: ₹2,00,000 - ₹3,00,000 p/m",
        "Salary: ₹2,00,000 - ₹3,00,000 in hand per month",
        "Salary: ₹1,50,000 – ₹2,50,000 (in-hand, monthly)",
        "Monthly in-hand salary: ₹2,00,000 - ₹3,00,000",
        "Salary: $15,000 - $20,000 per calendar month",
        "Salary: $15k-$20k/m",
        "Gehalt: €15.000 - €20.000 im Monat",
        "Salary: $15,000 - $20,000 bi-weekly",
        "Salary: $30,000 - $40,000 per quarter",
    ] {
        assert_eq!(salary_in_text(text), None, "{text}");
    }
    // A period word in another sentence, or a number after the range, is not about it.
    assert_eq!(salary_in_text("Salary: $130,000 - $160,000. Monthly team offsites."), cur(130_000, 160_000, "USD"));
    assert_eq!(salary_in_text("Salary: $130,000 - $160,000, 30 days of paid leave."), cur(130_000, 160_000, "USD"));
    // A counted period ("30 days", "40 hours", "5 pm") is not a pay period.
    assert_eq!(salary_in_text("We offer 30 days off and a salary of $130,000 - $160,000."), cur(130_000, 160_000, "USD"));
    assert_eq!(salary_in_text("Salary: $130,000 - $160,000 for 40 hours a week"), cur(130_000, 160_000, "USD"));
    assert_eq!(salary_in_text("Salary: $130,000 - $160,000 per year, paid monthly."), cur(130_000, 160_000, "USD"));
}

#[test]
fn a_period_word_about_a_perk_or_the_pay_schedule_keeps_an_annual_salary() {
    // A period word that describes a perk on top, the pay schedule of a yearly salary, or something
    // that is not pay at all does not make a plainly annual salary unknown.
    for (text, min, max) in [
        ("Salary: $130,000 - $160,000 + quarterly bonus", 130_000, 160_000),
        ("Base salary: $130,000 - $160,000 plus quarterly performance bonus", 130_000, 160_000),
        ("Salary: $130,000 - $160,000 plus a monthly home-office stipend", 130_000, 160_000),
        ("Salary: $130k - $160k (plus monthly allowance)", 130_000, 160_000),
        ("Annual salary: $140,000 - $170,000, paid monthly", 140_000, 170_000),
        ("Salary: $140,000 - $170,000, plus a monthly wellness stipend", 140_000, 170_000),
        ("Salary: $140,000 - $170,000 + home office budget each month", 140_000, 170_000),
        ("We offer monthly 1:1s and a salary of $150,000 - $180,000.", 150_000, 180_000),
        ("Salary: $140,000 - $170,000 with quarterly bonus", 140_000, 170_000),
        ("Base salary $140k - $170k + quarterly bonuses", 140_000, 170_000),
        ("Salary: $140,000 - $170,000 plus monthly wellness stipend", 140_000, 170_000),
        ("Salary: $140,000 - $170,000 + equity + daily lunches", 140_000, 170_000),
        ("Salary: $140,000 - $170,000 from day one", 140_000, 170_000),
        ("Salary $120k-$150k, Mon-Fri schedule", 120_000, 150_000),
        ("Salary: $140,000 to $170,000, paid bi-weekly", 140_000, 170_000),
        ("Salary: $140,000 - $170,000 (paid semi-monthly)", 140_000, 170_000),
        ("We are a 4-day week company with salary $140,000 - $170,000", 140_000, 170_000),
        ("Salary: $150,000 - $180,000 with flexible hours", 150_000, 180_000),
        ("Salary: $140,000 - $170,000 with flexible working hours and remote work", 140_000, 170_000),
        ("Salary: $150,000 - $180,000 and a four-day week", 150_000, 180_000),
        ("Salary: $150,000 - $180,000 + unlimited days off", 150_000, 180_000),
        ("Salary: $140,000 - $170,000 (H-1B sponsorship available)", 140_000, 170_000),
        ("Senior PM, salary $150k - $180k", 150_000, 180_000),
        // Mid-range amounts, where only the wording (not the size) can decide.
        ("Salary: $30,000 - $38,000 with flexible hours", 30_000, 38_000),
        ("Salary: $30,000 - $38,000 + quarterly bonus", 30_000, 38_000),
        ("Salary: $30,000 - $38,000 and a four-day week", 30_000, 38_000),
    ] {
        assert_eq!(salary_in_text(text), cur(min, max, "USD"), "{text}");
    }
    for (text, min, max) in [
        ("Salary: £60,000 - £75,000, paid monthly", 60_000, 75_000),
        ("Compensation: £150,000 - £180,000 base, paid twice a month", 150_000, 180_000),
    ] {
        assert_eq!(salary_in_text(text), cur(min, max, "GBP"), "{text}");
    }
    for text in [
        "Salary: €70,000 - €85,000, hybrid with two office days",
        "We're hiring a Frontend Engineer (m/f/d) with a salary of €70,000 - €85,000",
        "Frontend Developer (f/m/d), salary €70,000 - €85,000 per year",
    ] {
        assert_eq!(salary_in_text(text), cur(70_000, 85_000, "EUR"), "{text}");
    }
    for (field, min, max) in [
        ("$140,000 - $180,000 + quarterly bonus", 140_000, 180_000),
        ("$140,000 - $180,000 plus monthly wellness allowance", 140_000, 180_000),
        ("Annual: $140k-$170k, paid monthly", 140_000, 170_000),
        ("$140,000 - $170,000 paid bi-weekly", 140_000, 170_000),
        ("$120k - $150k, monthly bonus", 120_000, 150_000),
    ] {
        assert_eq!(parse_salary_field(field), cur(min, max, "USD"), "{field}");
    }
}

#[test]
fn monthly_pay_stays_unknown_past_perks_counts_and_long_clauses() {
    for text in [
        "Salary: ₹2,50,000 - ₹3,00,000 inclusive of all allowances per month",
        "Salary: ₹2,50,000 - ₹3,00,000 (CTC, inclusive of PF and gratuity) per month",
        "Salary: ₹2,50,000 - ₹3,00,000 fixed plus variable component, per month",
        "CTC: ₹2,00,000 - ₹3,00,000 fixed, plus performance incentive, monthly",
        "Salary: $12,000 - $15,000 USD, 40h/week, paid monthly",
        // A period word that a perk follows only after a comma or "plus" is still the pay period.
        "Salary: ₹2,00,000 - ₹3,00,000 monthly, bonus extra",
        "Salary: ₹2,00,000 - ₹3,00,000 monthly plus bonus",
    ] {
        assert_eq!(salary_in_text(text), None, "{text}");
    }
    assert_eq!(parse_salary_field("₹2,00,000 - ₹3,00,000 + annual bonus (monthly)"), None);
}

#[test]
fn small_amounts_need_a_per_year_word_to_count_as_annual() {
    // USD 3,000-10,000 is far more likely monthly pay than a year's salary.
    assert_eq!(parse_salary_field("USD 3,000 - 10,000"), None);
    assert_eq!(parse_salary_field("₹80,000 - ₹1,20,000"), None);
    assert_eq!(parse_salary_field("€9,000 - €11,000 per year"), cur(9_000, 11_000, "EUR"));
}

#[test]
fn bonus_equity_and_stipend_ranges_are_not_salary() {
    for text in [
        "We offer a $5,000-10,000 sign-on bonus; base salary is competitive.",
        "Annual bonus: $5,000 - $10,000.",
        "Equity worth $20,000 - $40,000 vests annually.",
        "Base salary plus a $20,000 - $40,000 equity grant.",
        "Relocation: $5,000 - $10,000 per year of the contract, salary on top.",
        // The perk right after the range is what the range is, even after "pay" or "annual".
        "We pay a $15,000 - $25,000 annual bonus.",
        "We give a $15,000 - $25,000 yearly bonus.",
        "$20,000 - $40,000 annual equity refresh",
        "Relocation package of $15,000 - $25,000 for movers.",
        // A noun between the modifier and the perk word ("annual learning budget").
        "We provide a $1,000 - $2,000 annual learning budget.",
        "We offer a $10,000 - $20,000 annual learning budget.",
        "You get a $2,000 - $5,000 yearly home office budget.",
        "A $2,000 - $4,000 annual travel allowance is included.",
        "$3,000 - $5,000 annual wellness stipend",
        // A small range with only "annual" after it is not a year's salary.
        "Join our $3,000 - $5,000 annual hackathon.",
    ] {
        assert_eq!(salary_in_text(text), None, "{text}");
    }
}

#[test]
fn a_salary_followed_by_perks_on_top_is_still_the_salary() {
    for (text, min, max) in [
        ("Salary range: $140,000 - $180,000 + equity", 140_000, 180_000),
        ("Base salary $140,000 - $180,000, equity and benefits", 140_000, 180_000),
        ("The salary range is $140,000 - $180,000 + bonus + equity.", 140_000, 180_000),
        ("Pay: $140k–$170k base + RSUs", 140_000, 170_000),
        ("Salary: $140,000 - $170,000 + relocation", 140_000, 170_000),
        ("Salary: $140k - $170k (equity on top)", 140_000, 170_000),
        ("Salary: $140,000 - $180,000 plus bonus and equity", 140_000, 180_000),
    ] {
        assert_eq!(salary_in_text(text), cur(min, max, "USD"), "{text}");
    }
}

#[test]
fn dollar_prefixes_and_explicit_codes_name_the_currency() {
    assert_eq!(parse_salary_field("C$120k - C$150k"), cur(120_000, 150_000, "CAD"));
    assert_eq!(parse_salary_field("CA$120,000 - CA$150,000"), cur(120_000, 150_000, "CAD"));
    assert_eq!(parse_salary_field("S$80,000 - S$100,000"), cur(80_000, 100_000, "SGD"));
    assert_eq!(parse_salary_field("S$60,000 - S$80,000 per annum"), cur(60_000, 80_000, "SGD"));
    assert_eq!(parse_salary_field("A$120k - A$150k"), cur(120_000, 150_000, "AUD"));
    assert_eq!(parse_salary_field("AU$120k - AU$150k"), cur(120_000, 150_000, "AUD"));
    assert_eq!(parse_salary_field("US$120k - US$150k"), cur(120_000, 150_000, "USD"));
    assert_eq!(salary_in_text("Salary: $90,000 - $110,000 CAD per year"), cur(90_000, 110_000, "CAD"));
    // Dollars we don't compare (or don't recognise) are unknown, never USD.
    assert_eq!(parse_salary_field("HK$600k - HK$800k"), None);
    assert_eq!(parse_salary_field("NZ$120k - NZ$150k"), None);
    assert_eq!(parse_salary_field("R$120k - R$150k"), None);
    assert_eq!(parse_salary_field("MX$600,000"), None);
}

#[test]
fn an_iso_code_before_or_after_a_dollar_sign_names_the_currency() {
    // "CAD $" / "AUD $" is how Canadian and Australian listings usually write it.
    assert_eq!(parse_salary_field("CAD $90,000 - $110,000"), cur(90_000, 110_000, "CAD"));
    assert_eq!(parse_salary_field("CAD $120,000 – $150,000 per year"), cur(120_000, 150_000, "CAD"));
    assert_eq!(parse_salary_field("AUD $150k - $180k"), cur(150_000, 180_000, "AUD"));
    assert_eq!(parse_salary_field("USD $120k - $150k"), cur(120_000, 150_000, "USD"));
    assert_eq!(salary_in_text("Salary: CAD $120,000 - $150,000."), cur(120_000, 150_000, "CAD"));
    // A currency we don't compare is unknown, never USD.
    for field in ["NZD $100k - $130k", "HKD $600k - $800k", "MXN $600,000 - $800,000", "$90k - $110k NZD", "$600k - $800k HKD"] {
        assert_eq!(parse_salary_field(field), None, "{field}");
    }
    assert_eq!(salary_in_text("Salary: NZD $100,000 - $130,000."), None);
    // A code in parentheses, after a unit, after "in", in lower case, or a currency named in words.
    for (field, c) in [
        ("$150,000 - $180,000 (AUD)", "AUD"),
        ("$150,000 - $180,000 per annum AUD", "AUD"),
        ("$150,000 – $180,000/yr AUD", "AUD"),
        ("$150,000 – $180,000 (AUD)", "AUD"),
        ("$150k-$180k + super (AUD)", "AUD"),
        ("$90k - $110k (CAD)", "CAD"),
        ("$90k-$110k (AUD)", "AUD"),
        ("$90,000 - $110,000 Canadian", "CAD"),
        ("cad $120k - $150k", "CAD"),
        ("$120k - $150k cad", "CAD"),
    ] {
        let s = parse_salary_field(field).unwrap_or_else(|| panic!("{field}: no salary"));
        assert_eq!(s.currency, c, "{field}");
    }
    for field in [
        "$100k - $130k (NZD)",
        "$100,000 - $130,000 NZ",
        "$90,000 - $110,000 (NZD)",
        "$90k - $110k in NZD",
        "$100k - $130k nzd",
        "nzd $100k - $130k",
    ] {
        assert_eq!(parse_salary_field(field), None, "{field}");
    }
    assert_eq!(salary_in_text("Salary: $150,000 - $180,000 (AUD)"), cur(150_000, 180_000, "AUD"));
    assert_eq!(salary_in_text("Salary: $120k–$150k (CAD) per year"), cur(120_000, 150_000, "CAD"));
    assert_eq!(salary_in_text("Salary: $90k - $110k (CAD)"), cur(90_000, 110_000, "CAD"));
    assert_eq!(salary_in_text("Salary: $90,000 - $110,000 Canadian dollars"), cur(90_000, 110_000, "CAD"));
    assert_eq!(salary_in_text("Salary: $150,000 - $180,000 (AUD) + super"), cur(150_000, 180_000, "AUD"));
    assert_eq!(salary_in_text("Salary: $100,000 - $130,000 (NZD)"), None);
    // A code that belongs to a later amount, or a tech word, is not the salary's currency.
    assert_eq!(salary_in_text("Salary: $140,000 - $170,000 + EUR 2,000 learning budget"), cur(140_000, 170_000, "USD"));
    assert_eq!(salary_in_text("Salary: $140,000 - $170,000 for PHP and Laravel work"), cur(140_000, 170_000, "USD"));
    // A word that is not a currency code next to "$" leaves it a plain dollar.
    assert_eq!(salary_in_text("Pay $140,000 - $170,000 per year"), cur(140_000, 170_000, "USD"));
    assert_eq!(salary_in_text("The base salary is $140,000 - $170,000."), cur(140_000, 170_000, "USD"));
}

#[test]
fn a_monthly_salary_never_hides_a_listing_behind_an_annual_floor() {
    let mut l = listing("Frontend Engineer", "Lumen", "Remote", true);
    l.salary = parse_salary_field("$5,000 - $7,000 / month");
    let v = check(&l, &floor(100_000, "USD"));
    assert!(v.pass, "{:?}", v.reasons);
}

fn floor(amount: u64, currency: &str) -> Preferences {
    Preferences { salary_floor: Some(SalaryFloor { amount, currency: currency.into() }), ..Default::default() }
}

#[test]
fn salary_floor_removes_only_stated_maxima_below_it() {
    let p = floor(100_000, "USD");
    let mut low = listing("Frontend Engineer", "Cheap Co", "Remote", true);
    low.salary = Some(Salary { min: 70_000, max: 90_000, currency: "USD".into() });
    let v = check(&low, &p);
    assert!(!v.pass);
    assert_eq!(v.reasons[0].filter, FilterKind::Salary);
    let mut ok = listing("Frontend Engineer", "Fair Co", "Remote", true);
    ok.salary = Some(Salary { min: 90_000, max: 120_000, currency: "USD".into() });
    assert!(check(&ok, &p).pass, "the stated maximum reaches the floor");
}

#[test]
fn unknown_salary_never_excludes_and_is_noted() {
    let p = floor(100_000, "USD");
    let v = check(&listing("Frontend Engineer", "Quiet Co", "Remote", true), &p);
    assert!(v.pass);
    assert!(v.notes.iter().any(|n| n.contains("salary") && n.contains("not stated")), "{:?}", v.notes);
    let mut eur = listing("Frontend Engineer", "Euro Co", "Remote", true);
    eur.salary = Some(Salary { min: 50_000, max: 60_000, currency: "EUR".into() });
    let v = check(&eur, &p);
    assert!(v.pass, "a different currency is not converted, so it never excludes");
    assert!(v.notes.iter().any(|n| n.contains("EUR")), "{:?}", v.notes);
}

// ------------------------------------------------------------------ combinations and apply

#[test]
fn every_broken_filter_is_reported() {
    let p = Preferences {
        locations: vec!["Bengaluru".into()],
        remote_ok: true,
        exclude_title_words: vec!["intern".into()],
        exclude_companies: vec!["Learn Co".into()],
        ..Default::default()
    };
    let l = listing("Frontend Intern", "Learn Co", "Paris (on-site)", false);
    assert!(!check(&l, &p).pass);
    let k = kinds(&l, &p);
    assert!(k.contains(&FilterKind::Location) && k.contains(&FilterKind::TitleWord) && k.contains(&FilterKind::Company), "{k:?}");
}

#[test]
fn apply_splits_kept_and_filtered_and_counts_per_filter() {
    let p = Preferences { locations: vec!["Bengaluru".into()], remote_ok: true, exclude_title_words: vec!["intern".into()], ..Default::default() };
    let input = vec![
        listing("Frontend Engineer", "A", "Bengaluru, India", false),
        listing("Frontend Intern", "B", "Remote", true),
        listing("Frontend Engineer", "C", "Berlin", false),
        listing("Senior React Engineer", "D", "Remote", true),
        listing("Frontend Intern", "E", "Paris", false),
    ];
    let split = apply(input, &p);
    let kept: Vec<&str> = split.kept.iter().map(|l| l.company.as_str()).collect();
    assert_eq!(kept, vec!["A", "D"], "order is kept");
    let filtered: Vec<&str> = split.filtered.iter().map(|f| f.listing.company.as_str()).collect();
    assert_eq!(filtered, vec!["B", "C", "E"]);
    assert_eq!(split.counts.get(&FilterKind::TitleWord), Some(&2));
    assert_eq!(split.counts.get(&FilterKind::Location), Some(&2));
    assert!(split.filtered.iter().all(|f| !f.reasons.is_empty()));
}

#[test]
fn apply_with_defaults_keeps_everything() {
    let input = vec![listing("Frontend Intern", "B", "Remote", true), listing("Staff Engineer", "C", "Berlin", false)];
    let split = apply(input.clone(), &Preferences::default());
    assert_eq!(split.kept, input);
    assert!(split.filtered.is_empty() && split.counts.is_empty());
}

#[test]
fn reasons_only_use_facts_from_the_listing_and_the_preferences() {
    let p = Preferences {
        locations: vec!["Bengaluru".into()],
        remote_ok: false,
        seniority_min: Some(Level::Mid),
        seniority_max: Some(Level::Senior),
        exclude_title_words: vec!["intern".into(), "web3".into()],
        exclude_companies: vec!["Paris SaaS".into()],
        salary_floor: Some(SalaryFloor { amount: 3_000_000, currency: "INR".into() }),
        ..Default::default()
    };
    let mut l = listing("Staff Web3 Intern", "Paris SaaS", "Paris (on-site)", false);
    l.salary = Some(Salary { min: 1_500_000, max: 2_000_000, currency: "INR".into() });
    let v = check(&l, &p);
    assert_eq!(v.reasons.len(), 5, "{:?}", v.reasons);
    // The amounts as shown (grouped), from the listing's salary and the floor.
    let source = format!("{} {} {} 1,500,000 2,000,000 3,000,000 INR\n{}", l.title, l.company, l.location, serde_json::to_string(&p).unwrap());
    for r in v.reasons {
        assert_eq!(new_fact_problem(&source, &r.message), None, "{}", r.message);
    }
}

// ------------------------------------------------------------------ validation

fn field_of(p: Preferences) -> String {
    p.validate().unwrap_err().field
}

#[test]
fn validation_names_the_bad_field() {
    let w = Weights { recency: -0.1, ..Default::default() };
    assert_eq!(field_of(Preferences { weights: w, ..Default::default() }), "weights.recency");
    let w = Weights { title_similarity: 1.5, ..Default::default() };
    assert_eq!(field_of(Preferences { weights: w, ..Default::default() }), "weights.title_similarity");
    let w = Weights { source_quality: f64::NAN, ..Default::default() };
    assert_eq!(field_of(Preferences { weights: w, ..Default::default() }), "weights.source_quality");
    let zero = Weights {
        skill_coverage: 0.0,
        must_have_coverage: 0.0,
        seniority_fit: 0.0,
        title_similarity: 0.0,
        location_fit: 0.0,
        recency: 0.0,
        company_preference: 0.0,
        source_quality: 0.0,
    };
    assert_eq!(field_of(Preferences { weights: zero, ..Default::default() }), "weights");
    assert_eq!(field_of(Preferences { seniority_min: Some(Level::Staff), seniority_max: Some(Level::Junior), ..Default::default() }), "seniority_min");
    assert_eq!(field_of(Preferences { remote_only: true, remote_ok: false, ..Default::default() }), "remote_only");
    assert_eq!(field_of(Preferences { locations: vec!["x".repeat(61)], ..Default::default() }), "locations");
    assert_eq!(field_of(Preferences { locations: (0..21).map(|i| format!("City {i}")).collect(), ..Default::default() }), "locations");
    assert_eq!(field_of(Preferences { exclude_title_words: vec!["   ".into()], ..Default::default() }), "exclude_title_words");
    assert_eq!(field_of(Preferences { exclude_title_words: vec!["bad\u{0}word".into()], ..Default::default() }), "exclude_title_words");
    assert_eq!(field_of(Preferences { exclude_companies: vec!["y".repeat(81)], ..Default::default() }), "exclude_companies");
    assert_eq!(field_of(floor(0, "USD")), "salary_floor.amount");
    assert_eq!(field_of(floor(2_000_000_000, "USD")), "salary_floor.amount");
    assert_eq!(field_of(floor(100_000, "DOGE")), "salary_floor.currency");
}

#[test]
fn validation_trims_and_dedupes() {
    let p = Preferences {
        locations: vec!["  Bengaluru ".into(), "bengaluru".into(), "Remote  APAC".into()],
        exclude_title_words: vec!["Intern".into(), "intern".into()],
        exclude_companies: vec![" Quanta ".into()],
        salary_floor: Some(SalaryFloor { amount: 100_000, currency: "usd".into() }),
        ..Default::default()
    }
    .validate()
    .unwrap();
    assert_eq!(p.locations, vec!["Bengaluru", "Remote APAC"]);
    assert_eq!(p.exclude_title_words, vec!["Intern"]);
    assert_eq!(p.exclude_companies, vec!["Quanta"]);
    assert_eq!(p.salary_floor.unwrap().currency, "USD");
}

#[test]
fn unknown_fields_are_rejected_when_parsing() {
    let err = serde_json::from_str::<Preferences>(r#"{"remote_ok": true, "favourite_colour": "blue"}"#).unwrap_err();
    assert!(err.to_string().contains("favourite_colour"), "{err}");
    // Missing fields take their defaults (the E3 fixture header only sets three).
    let p: Preferences = serde_json::from_str(r#"{"locations": ["Bengaluru"], "remote_ok": true, "exclude_title_words": ["intern", "sales"]}"#).unwrap();
    assert_eq!(p.weights, Weights::default());
    assert!(!p.remote_only);
}

// ------------------------------------------------------------------ eligibility (improve-job-search D3)

mod eligibility_and_new_filters {
    use resume::jobsearch::{enrich, AlsoOn, Listing};
    use resume::matching::eligibility::Verdict as Elig;
    use resume::matching::filter::{apply, apply_with, ActiveFilter, FilterKind, Origin};
    use resume::matching::preferences::{EmploymentType, Origins, PostedWithin, Preferences, SearchFilters, WorkMode};
    use resume::jobs::salary::Salary;

    const TODAY: &str = "2026-12-07";

    fn job(title: &str, location: &str, description: &str) -> Listing {
        let mut l = Listing {
            id: format!("{title}|{location}|{description}"),
            title: title.into(),
            company: "Demo Co".into(),
            location: location.into(),
            remote: true,
            url: "https://example.test/job".into(),
            source: "remotive".into(),
            description: description.into(),
            ..Default::default()
        };
        enrich(&mut l, resume::matching::features::days_from_iso(TODAY));
        l
    }

    fn india() -> Preferences {
        Preferences { locations: vec!["Bengaluru".into()], ..Default::default() }
    }

    fn hidden_reason(l: Listing, p: &Preferences) -> Option<String> {
        let s = apply(vec![l], p);
        s.filtered.first().and_then(|f| f.reasons.iter().find(|r| r.filter == FilterKind::Eligibility)).map(|r| r.message.clone())
    }

    fn kept_verdict(l: Listing, p: &Preferences) -> Option<Elig> {
        let s = apply(vec![l], p);
        assert!(s.filtered.is_empty(), "kept: {:?}", s.filtered.first().map(|f| &f.reasons));
        s.kept[0].eligibility.as_ref().map(|e| e.verdict)
    }

    #[test]
    fn us_only_remote_listing_for_a_user_in_india() {
        let s = apply(vec![job("React Developer", "Remote (US only)", "Build dashboards.")], &india());
        assert_eq!(s.filtered.len(), 1);
        let f = &s.filtered[0];
        assert_eq!(f.reasons[0].filter, FilterKind::Eligibility);
        assert_eq!(f.reasons[0].message, "Only US", "the gazetteer label passes the fact guard");
        assert_eq!(f.reasons[0].origin, Origin::Preferences);
        assert_eq!(f.listing.eligibility.as_ref().unwrap().verdict, Elig::Excluded);
        assert_eq!(s.counts[&FilterKind::Eligibility], 1);
    }

    #[test]
    fn phrases_time_zones_and_labels() {
        let p = Preferences { work_regions: vec!["IN".into()], ..Default::default() };
        assert_eq!(hidden_reason(job("Frontend Engineer", "Remote", "You must be authorized to work in the United States."), &p).as_deref(), Some("Only US"));
        assert_eq!(hidden_reason(job("Frontend Engineer", "Remote", "You must work US time zones."), &p).as_deref(), Some("Only US time zones"));
        assert_eq!(hidden_reason(job("Frontend Engineer", "Remote (US or Canada)", ""), &p).as_deref(), Some("Only US or Canada"));
        assert_eq!(hidden_reason(job("Frontend Engineer", "Remote", "You must be based in the US, Canada or Mexico."), &p).as_deref(), Some("Only US, Canada or Mexico"));
        assert_eq!(hidden_reason(job("Frontend Engineer", "Remote (EU)", ""), &p).as_deref(), Some("Only EU"));
    }

    #[test]
    fn the_users_region_or_time_zone_is_included() {
        let p = Preferences { work_regions: vec!["IN".into()], ..Default::default() };
        assert_eq!(kept_verdict(job("Frontend Engineer", "Remote (APAC)", ""), &p), Some(Elig::Ok));
        assert_eq!(kept_verdict(job("Frontend Engineer", "Remote", "Open to candidates in the US or India."), &p), Some(Elig::Ok));
        // Within the 2 h tolerance: a user in the UAE (UTC+4) and CET (UTC+1/+2) hours.
        let uae = Preferences { work_regions: vec!["AE".into()], ..Default::default() };
        assert_eq!(kept_verdict(job("Frontend Engineer", "Remote", "You must work CET hours only."), &uae), Some(Elig::Ok));
    }

    #[test]
    fn ambiguous_or_soft_wording_is_kept_with_a_check() {
        let p = Preferences { work_regions: vec!["IN".into()], ..Default::default() };
        for l in [job("Frontend Engineer", "Remote - CA", "Join our team."), job("Frontend Engineer", "Remote", "Preferably based in Europe.")] {
            let s = apply(vec![l], &p);
            let e = s.kept[0].eligibility.as_ref().expect("eligibility recorded");
            assert_eq!(e.verdict, Elig::Check);
            assert!(!e.evidence.is_empty());
        }
    }

    #[test]
    fn false_friends_and_unknown_regions_and_hiding_off() {
        let p = Preferences { work_regions: vec!["IN".into()], ..Default::default() };
        for d in ["Our office is in Indianapolis, Indiana; we hire remotely anywhere in the world.", "Salary in EUR."] {
            let l = job("Frontend Engineer", "Remote", d);
            assert!(l.eligibility.is_none(), "{d}");
            assert_eq!(kept_verdict(l, &p), None);
        }
        // No locations and no work regions: never hidden, marked check.
        assert_eq!(kept_verdict(job("Frontend Engineer", "Remote (US only)", ""), &Preferences::default()), Some(Elig::Check));
        let off = Preferences { hide_ineligible: false, ..india() };
        assert_eq!(kept_verdict(job("Frontend Engineer", "Remote (US only)", ""), &off), Some(Elig::Check));
    }

    // ------------------------------------------------------------------ D7

    fn dated(mut l: Listing, posted: Option<&str>) -> Listing {
        l.posted = posted.map(str::to_string);
        enrich(&mut l, resume::matching::features::days_from_iso(TODAY));
        l
    }

    fn reason(l: Listing, p: &Preferences, kind: FilterKind) -> Option<String> {
        apply(vec![l], p).filtered.first().and_then(|f| f.reasons.iter().find(|r| r.filter == kind)).map(|r| r.message.clone())
    }

    #[test]
    fn date_posted() {
        let p = Preferences { posted_within: PostedWithin::D7, ..Default::default() };
        let old = dated(job("Frontend Engineer", "Remote", ""), Some("2026-11-20"));
        assert_eq!(reason(old, &p, FilterKind::Posted).as_deref(), Some("posted 17 days ago; you chose the past 7 days"));
        let s = apply(vec![dated(job("Frontend Engineer", "Remote", ""), None)], &p);
        assert_eq!(s.kept.len(), 1);
        assert!(s.kept[0].notes.contains(&"date not stated".to_string()), "{:?}", s.kept[0].notes);
    }

    #[test]
    fn only_with_salary() {
        let p = Preferences { salary_required: true, ..Default::default() };
        assert_eq!(reason(job("Frontend Engineer", "Remote", "Build things."), &p, FilterKind::SalaryMissing).as_deref(), Some("salary not stated"));
        let mut paid = job("Frontend Engineer", "Remote", "Build things.");
        paid.salary = Some(Salary { min: 1, max: 2, currency: "USD".into() });
        assert!(apply(vec![paid], &p).filtered.is_empty());
        assert!(apply(vec![job("Frontend Engineer", "Remote", "")], &Preferences::default()).filtered.is_empty());
    }

    #[test]
    fn work_mode_and_employment_type() {
        let p = Preferences { work_modes: vec![WorkMode::Remote], employment_types: vec![EmploymentType::FullTime], ..Default::default() };
        let mut hybrid = job("Frontend Engineer (Hybrid)", "Berlin", "Full-time role.");
        hybrid.remote = false;
        enrich(&mut hybrid, None);
        assert_eq!(reason(hybrid, &p, FilterKind::WorkMode).as_deref(), Some("hybrid; you chose remote"));
        assert_eq!(reason(job("Frontend Contractor", "Remote", ""), &p, FilterKind::EmploymentType).as_deref(), Some("contract; you chose full-time"));
        let s = apply(vec![job("Frontend Engineer", "Remote", "Build things.")], &p);
        assert_eq!(s.kept.len(), 1);
        assert!(s.kept[0].notes.contains(&"employment type not stated".to_string()));
    }

    #[test]
    fn keywords() {
        let p = Preferences { must_have_keywords: vec!["graphql".into()], exclude_keywords: vec!["php".into()], ..Default::default() };
        assert_eq!(reason(job("Frontend Engineer", "Remote", "React and TypeScript."), &p, FilterKind::MustHave).as_deref(), Some("doesn't mention graphql"));
        assert_eq!(reason(job("Frontend Engineer", "Remote", "GraphQL APIs and some PHP."), &p, FilterKind::ExcludedKeyword).as_deref(), Some("mentions php"));
        assert!(apply(vec![job("Frontend Engineer", "Remote", "GraphQL APIs.")], &p).filtered.is_empty());
        // Whole words: "phpunit" is not "php".
        assert!(apply(vec![job("Frontend Engineer", "Remote", "GraphQL and phpunit.")], &p).filtered.is_empty());
    }

    // ------------------------------------------------------------------ visa (fix-job-search-visa)

    /// Needs a visa, can work in India, and would consider a move (eligibility hiding off, so an
    /// on-site job abroad reaches the visa rule).
    fn visa_user() -> Preferences {
        Preferences { visa_sponsorship: true, work_regions: vec!["IN".into()], hide_ineligible: false, ..Default::default() }
    }

    fn onsite(title: &str, location: &str, description: &str) -> Listing {
        let mut l = job(title, location, description);
        l.remote = false;
        enrich(&mut l, resume::matching::features::days_from_iso(TODAY));
        l
    }

    fn kept_one(l: Listing, p: &Preferences) -> Listing {
        let s = apply(vec![l], p);
        assert!(s.filtered.is_empty(), "kept: {:?}", s.filtered.first().map(|f| &f.reasons));
        s.kept.into_iter().next().unwrap()
    }

    #[test]
    fn visa_sponsorship() {
        // A job that needs a move: offered is kept, "says no" is hidden, not mentioned is kept with a note.
        let p = visa_user();
        assert!(apply(vec![onsite("Frontend Engineer", "Berlin, Germany", "Visa sponsorship available.")], &p).filtered.is_empty());
        assert_eq!(reason(onsite("Frontend Engineer", "Berlin, Germany", "We are unable to sponsor visas."), &p, FilterKind::Visa).as_deref(), Some("says no visa sponsorship"));
        let kept = kept_one(onsite("Frontend Engineer", "Berlin, Germany", "Build things."), &p);
        assert!(kept.notes.contains(&"visa sponsorship not mentioned".to_string()), "{:?}", kept.notes);
    }

    #[test]
    fn visa_on_site_in_the_users_own_country_is_kept_without_a_note() {
        let p = visa_user();
        for loc in ["Bengaluru, India", "India", "Mumbai"] {
            let kept = kept_one(onsite("Frontend Engineer", loc, "Build things. No visa sponsorship."), &p);
            assert!(!kept.notes.iter().any(|n| n.contains("visa")), "{loc}: {:?}", kept.notes);
        }
        // Saved locations count as the user's places too.
        let by_place = Preferences { visa_sponsorship: true, locations: vec!["Bengaluru".into()], ..Default::default() };
        let kept = kept_one(onsite("Frontend Engineer", "Bangalore", "We do not sponsor visas."), &by_place);
        assert!(!kept.notes.iter().any(|n| n.contains("visa")), "{:?}", kept.notes);
    }

    #[test]
    fn visa_remote_open_to_the_user_is_kept() {
        let p = Preferences { visa_sponsorship: true, locations: vec!["Bengaluru".into()], work_regions: vec!["IN".into()], ..Default::default() };
        for (loc, d) in [("Remote", "We are unable to sponsor visas."), ("Worldwide", "Build things."), ("Remote (India)", "No visa sponsorship."), ("Remote (APAC)", "Build things.")] {
            let kept = kept_one(job("Frontend Engineer", loc, d), &p);
            assert!(!kept.notes.iter().any(|n| n.contains("visa")), "{loc}: {:?}", kept.notes);
        }
    }

    #[test]
    fn visa_remote_restricted_elsewhere_needs_a_move() {
        let p = visa_user();
        assert_eq!(reason(job("Frontend Engineer", "Remote (US only)", "We cannot sponsor visas."), &p, FilterKind::Visa).as_deref(), Some("says no visa sponsorship"));
        let kept = kept_one(job("Frontend Engineer", "Remote (US only)", "Build things."), &p);
        assert!(kept.notes.contains(&"visa sponsorship not mentioned".to_string()), "{:?}", kept.notes);
    }

    #[test]
    fn visa_unclear_place_never_hides() {
        let p = visa_user();
        let kept = kept_one(onsite("Frontend Engineer", "", "We do not sponsor visas."), &p);
        assert!(kept.notes.contains(&"says no visa sponsorship".to_string()), "{:?}", kept.notes);
        let kept = kept_one(onsite("Frontend Engineer", "", "Build things."), &p);
        assert!(!kept.notes.iter().any(|n| n.contains("visa")), "{:?}", kept.notes);
    }

    #[test]
    fn visa_review_cases() {
        let p = visa_user();
        // A region list the user isn't in, but their time zone fits: open to them, no move.
        let kept = kept_one(job("Frontend Engineer", "Remote", "You must be based in the US. Must be available during India hours. No visa sponsorship."), &p);
        assert!(!kept.notes.iter().any(|n| n.contains("visa")), "{:?}", kept.notes);
        // Hybrid in Berlin, even when the portal flags it remote: the on-site place decides.
        let mut hybrid = job("Frontend Engineer (Hybrid)", "Berlin, Germany", "Two days remote. No visa sponsorship.");
        enrich(&mut hybrid, resume::matching::features::days_from_iso(TODAY));
        assert_eq!(reason(hybrid, &p, FilterKind::Visa).as_deref(), Some("says no visa sponsorship"));
        // Where the user can work is unknown: a named office is not known to need a move.
        let unknown = Preferences { visa_sponsorship: true, hide_ineligible: false, ..Default::default() };
        let kept = kept_one(onsite("Frontend Engineer", "Bengaluru, India", "No visa sponsorship."), &unknown);
        assert!(kept.notes.contains(&"says no visa sponsorship".to_string()), "{:?}", kept.notes);
        assert!(!kept.visa_unclear);
        // Already hidden for eligibility: one reason, not two.
        let hide = Preferences { hide_ineligible: true, ..visa_user() };
        let s = apply(vec![job("Frontend Engineer", "Remote (US only)", "No visa sponsorship.")], &hide);
        assert_eq!(s.filtered[0].reasons.iter().map(|r| r.filter).collect::<Vec<_>>(), vec![FilterKind::Eligibility]);
    }

    #[test]
    fn visa_counts_only_what_it_hid() {
        let p = visa_user();
        let s = apply(
            vec![
                onsite("Frontend Engineer", "Bengaluru, India", "Build things."),
                job("Frontend Engineer", "Remote", "Build things."),
                onsite("Frontend Engineer", "Berlin, Germany", "Build things."),
                onsite("Frontend Engineer", "Berlin, Germany", "No visa sponsorship."),
            ],
            &p,
        );
        assert_eq!(s.kept.len(), 3);
        assert_eq!(s.counts.get(&FilterKind::Visa), Some(&1));
        let a = s.active.iter().find(|a| a.kind == FilterKind::Visa).unwrap();
        assert_eq!(a.hidden, 1);
    }

    #[test]
    fn source() {
        let p = Preferences { sources: vec!["remotive".into()], ..Default::default() };
        let mut other = job("Frontend Engineer", "Remote", "");
        other.source = "arbeitnow".into();
        assert_eq!(reason(other.clone(), &p, FilterKind::Source).as_deref(), Some("from arbeitnow; you chose 1 source"));
        other.also_on = vec![AlsoOn { source: "remotive".into(), url: "https://x.test/2".into(), id: "2".into() }];
        assert!(apply(vec![other], &p).filtered.is_empty(), "a grouped listing also on Remotive is kept");
    }

    #[test]
    fn quick_filters_origins_counts_and_active_filters() {
        let saved = Preferences { work_modes: vec![WorkMode::Remote], must_have_keywords: vec!["react".into()], ..india() };
        let quick: SearchFilters = serde_json::from_value(serde_json::json!({ "work_modes": [], "posted_within": "7d" })).unwrap();
        let (p, origins) = saved.with_quick(&quick).unwrap();
        let mut hybrid = job("React Engineer (Hybrid)", "Bengaluru", "React work.");
        hybrid.remote = false;
        let hybrid = dated(hybrid, Some("2026-12-06"));
        let old = dated(job("React Engineer", "Remote", "React work."), Some("2026-11-01"));
        let us = job("React Engineer", "Remote (US only)", "React work.");
        let s = apply_with(vec![hybrid, old, us], &p, &origins);
        assert_eq!(s.kept.len(), 1, "the hybrid listing shows for this search");
        let origin_of = |k: FilterKind| s.filtered.iter().flat_map(|f| &f.reasons).find(|r| r.filter == k).map(|r| r.origin);
        assert_eq!(origin_of(FilterKind::Posted), Some(Origin::Quick));
        assert_eq!(origin_of(FilterKind::Eligibility), Some(Origin::Preferences));
        let active: Vec<&ActiveFilter> = s.active.iter().collect();
        let find = |k: FilterKind| active.iter().find(|a| a.kind == k).map(|a| (a.origin, a.hidden));
        assert_eq!(find(FilterKind::Posted), Some((Origin::Quick, 1)));
        assert_eq!(find(FilterKind::Eligibility), Some((Origin::Preferences, 1)));
        assert_eq!(find(FilterKind::MustHave), Some((Origin::Preferences, 0)), "active filters that hid nothing are listed");
        assert_eq!(find(FilterKind::WorkMode), None, "removed for this search");
        assert_eq!(s.counts.get(&FilterKind::Posted), Some(&1));
        let _ = Origins::default();
    }
}
