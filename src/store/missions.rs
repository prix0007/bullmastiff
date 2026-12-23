//! Mission facts shared by the generators (jd-title-headline D5).

use crate::tracker::Application;

/// One line, single-spaced; None when blank.
fn clean(v: Option<&str>) -> Option<String> {
    v.map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty())
}

/// The mission's role and company for a draft: `app.role` and `app.company`, each None when unset
/// or blank. Callers apply the precedence request value, then this, then the listing's
/// title/company, then none (see [`draft_role_company`]). The mission name (`app.job`) is never a role.
pub fn role_company(app: &Application) -> (Option<String>, Option<String>) {
    (clean(app.role.as_deref()), clean(app.company.as_deref()))
}

/// The role and company a draft names, in order: the request's value, the mission's own
/// ([`role_company`], the user's edits included), the listing's title (as a role, through
/// [`crate::jobs::clean::role_title`]) or company, then none. The mission name is never used:
/// with no role a draft says "this role".
pub fn draft_role_company(app: Option<&Application>, req_role: Option<&str>, req_company: Option<&str>) -> (Option<String>, Option<String>) {
    let (role, company) = app.map(role_company).unwrap_or_default();
    let source = app.and_then(|a| a.report.source.as_ref());
    let company = clean(req_company).or(company).or_else(|| clean(source.and_then(|s| s.company.as_deref())));
    let role = clean(req_role)
        .or(role)
        .or_else(|| source.and_then(|s| s.title.as_deref()).and_then(|t| crate::jobs::clean::role_title(t, company.as_deref())));
    (role, company)
}
