//! Listing facets (improve-job-search D6): work mode, employment type, visa and age.

use resume::jobsearch::{parse_remotive, Listing};
use resume::matching::facets::{detect, Visa};
use resume::matching::preferences::{EmploymentType, WorkMode};

fn l(title: &str, location: &str, remote: bool, description: &str) -> Listing {
    Listing { title: title.into(), location: location.into(), remote, description: description.into(), url: "https://x.test/1".into(), ..Default::default() }
}

#[test]
fn work_mode() {
    assert_eq!(detect(&l("Frontend Engineer (Hybrid)", "Berlin", false, ""), None).work_mode, Some(WorkMode::Hybrid));
    assert_eq!(detect(&l("Frontend Engineer", "Berlin - Hybrid", false, ""), None).work_mode, Some(WorkMode::Hybrid));
    assert_eq!(detect(&l("Frontend Engineer", "Anywhere", false, ""), None).work_mode, Some(WorkMode::Remote));
    assert_eq!(detect(&l("Frontend Engineer", "", true, ""), None).work_mode, Some(WorkMode::Remote));
    assert_eq!(detect(&l("Frontend Engineer", "Pune", false, "A hybrid role: three days in the office."), None).work_mode, Some(WorkMode::Hybrid));
    assert_eq!(detect(&l("Frontend Engineer", "Pune", false, "Build React apps."), None).work_mode, Some(WorkMode::Onsite));
    assert_eq!(detect(&l("Frontend Engineer", "", false, "Build React apps."), None).work_mode, None);
}

#[test]
fn employment_type() {
    let t = |title: &str, d: &str| detect(&l(title, "Remote", true, d), None).employment_type;
    assert_eq!(t("Frontend Contractor", ""), Some(EmploymentType::Contract));
    assert_eq!(t("Frontend Engineer (Part-time)", ""), Some(EmploymentType::PartTime));
    assert_eq!(t("Frontend Intern", ""), Some(EmploymentType::Internship));
    assert_eq!(t("Frontend Engineer", "This is a full-time, permanent role."), Some(EmploymentType::FullTime));
    assert_eq!(t("Frontend Engineer", "A 6-month contract role."), Some(EmploymentType::Contract));
    assert_eq!(t("Blockchain Engineer", "Write smart contracts in Solidity."), None, "a smart contract is not a contract job");
    assert_eq!(t("Frontend Engineer", "Build React apps."), None);
    // The source's own field wins: Remotive job_type.
    let body = r#"{"jobs":[{"title":"UI Engineer","company_name":"Demo","candidate_required_location":"Worldwide","url":"https://x.test/r","job_type":"contract","description":"Full-time role.","publication_date":"2026-12-01"}]}"#;
    let r = parse_remotive(body).unwrap();
    assert_eq!(detect(&r[0], None).employment_type, Some(EmploymentType::Contract));
}

#[test]
fn lever_commitment_is_read() {
    let body = r#"[{"text":"UI Engineer","hostedUrl":"https://jobs.lever.co/demo/1","categories":{"location":"Remote","commitment":"Part-time"},"descriptionPlain":"Build things.","createdAt":1764547200000}]"#;
    let r = resume::jobsearch::parse_lever_list(body, "demo").unwrap();
    assert_eq!(detect(&r[0], None).employment_type, Some(EmploymentType::PartTime));
}

#[test]
fn visa() {
    let v = |d: &str| detect(&l("Frontend Engineer", "Remote", true, d), None).visa;
    assert_eq!(v("Visa sponsorship available for the right candidate."), Some(Visa::Offered));
    assert_eq!(v("We sponsor visas."), Some(Visa::Offered));
    assert_eq!(v("We are unable to sponsor visas."), Some(Visa::NotOffered));
    assert_eq!(v("No visa sponsorship."), Some(Visa::NotOffered));
    assert_eq!(v("Candidates must not require sponsorship."), Some(Visa::NotOffered));
    assert_eq!(v("Build React apps."), None);
}

#[test]
fn posted_days() {
    let mut x = l("Frontend Engineer", "Remote", true, "");
    x.posted = Some("2026-11-20".into());
    let today = resume::matching::features::days_from_iso("2026-12-07");
    assert_eq!(detect(&x, today).posted_days, Some(17));
    x.posted = None;
    assert_eq!(detect(&x, today).posted_days, None);
    x.posted = Some("2026-12-09".into());
    assert_eq!(detect(&x, today).posted_days, Some(0), "a future date counts as today");
}

#[test]
fn visa_negations_with_curly_apostrophes_and_adverbs() {
    let v = |d: &str| detect(&l("Frontend Engineer", "Remote", true, d), None).visa;
    assert_eq!(v("We don’t offer visa sponsorship."), Some(Visa::NotOffered));
    assert_eq!(v("We do not currently offer visa sponsorship."), Some(Visa::NotOffered));
    assert_eq!(v("We are currently unable to sponsor visas."), Some(Visa::NotOffered));
}
