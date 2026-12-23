//! Where the user can work, when nothing about it is saved (fix-d): the regions fall back to the
//! profile (basics.location, then the most recent role's location), the eligibility filter and the
//! location_fit feature use the same regions, and saved preferences always win.
//! Fictional data only (Jordan Sample, Bengaluru as the city).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::fetch::Sources;
use resume::jobsearch::{enrich, Endpoints, Listing};
use resume::matching::eligibility::{ProfilePlaces, RegionBasis, UserRegions};
use resume::matching::features::location_fit;
use resume::matching::filter::{self, FilterKind};
use resume::matching::preferences::Preferences;
use resume::server::{router, AppConfig, AppState, JobSearchConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tower::ServiceExt;

fn bengaluru() -> ProfilePlaces {
    ProfilePlaces { location: Some("Bengaluru".into()), recent_role: None }
}

fn prefs_with(places: ProfilePlaces) -> Preferences {
    Preferences { profile_places: places, ..Default::default() }
}

/// A listing with its eligibility read, as a search enriches it.
fn listing(id: &str, location: &str, remote: bool, description: &str) -> Listing {
    let mut l = Listing {
        id: id.into(),
        title: "Frontend Engineer".into(),
        company: format!("Sample {}", id.replace('-', " ")),
        location: location.into(),
        remote,
        description: description.into(),
        url: format!("https://example.test/{id}"),
        source: "arbeitnow".into(),
        ..Default::default()
    };
    enrich(&mut l, None);
    l
}

/// The mix the user complained about, each labelled kept (true) or hidden (false) for a user in India.
fn mix() -> Vec<(Listing, bool)> {
    vec![
        (listing("in-onsite", "Bengaluru, India", false, "Build our React app."), true),
        (listing("in-alias", "Bangalore", false, "Build our React app."), true),
        (listing("in-hybrid", "Pune, India", false, "Hybrid, three days in the office."), true),
        (listing("world", "Remote (Worldwide)", true, "Build our editor in React."), true),
        (listing("apac", "Remote (APAC)", true, "Build our design system."), true),
        (listing("remote-in", "Remote - India, Singapore", true, "Build our mobile web."), true),
        (listing("us-only", "Remote (US only)", true, "Build dashboards in React."), false),
        (listing("eu-only", "Remote (EU)", true, "Build our analytics UI."), false),
        (listing("berlin", "Berlin, Germany", false, "On-site in our office."), false),
        (listing("london", "London", false, "Join our London team."), false),
    ]
}

fn ids(v: &[Listing]) -> Vec<String> {
    v.iter().map(|l| l.id.clone()).collect()
}

// ------------------------------------------------------------------ the fallback chain

#[test]
fn with_nothing_saved_the_regions_come_from_the_profile_location() {
    let u = UserRegions::resolve(&prefs_with(bengaluru()));
    assert_eq!(u.codes, vec!["IN".to_string()]);
    assert_eq!(u.basis, RegionBasis::ProfileLocation);
    assert_eq!(u.place.as_deref(), Some("Bengaluru"));
    assert!(u.inferred);
}

#[test]
fn then_from_the_most_recent_role() {
    let places = ProfilePlaces { location: None, recent_role: Some("Bengaluru, India".into()) };
    let u = UserRegions::resolve(&prefs_with(places));
    assert_eq!((u.codes.clone(), u.basis, u.place.as_deref()), (vec!["IN".to_string()], RegionBasis::RecentRole, Some("Bengaluru, India")));
    // A profile location that names no known place falls through to the role.
    let places = ProfilePlaces { location: Some("Somewhere nice".into()), recent_role: Some("Berlin".into()) };
    let u = UserRegions::resolve(&prefs_with(places));
    assert_eq!((u.codes.clone(), u.basis), (vec!["DE".to_string()], RegionBasis::RecentRole));
    // Nothing known anywhere: unknown, and nothing is hidden.
    let u = UserRegions::resolve(&prefs_with(ProfilePlaces::default()));
    assert!(u.is_empty());
    assert_eq!(u.basis, RegionBasis::Unknown);
}

#[test]
fn saved_preferences_always_win_over_the_profile() {
    let p = Preferences { work_regions: vec!["DE".into()], profile_places: bengaluru(), ..Default::default() };
    let u = UserRegions::resolve(&p);
    assert_eq!((u.codes.clone(), u.basis, u.place.clone()), (vec!["DE".to_string()], RegionBasis::WorkRegions, None));
    let p = Preferences { locations: vec!["Berlin".into()], profile_places: bengaluru(), ..Default::default() };
    let u = UserRegions::resolve(&p);
    assert_eq!((u.codes.clone(), u.basis), (vec!["DE".to_string()], RegionBasis::Locations));
    // Saved locations that name no country still win: the profile does not override them.
    let p = Preferences { locations: vec!["Remote".into()], profile_places: bengaluru(), ..Default::default() };
    assert!(UserRegions::resolve(&p).is_empty());
}

#[test]
fn profile_places_read_basics_then_the_current_role() {
    let raw = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/apply/profile.toml")).unwrap();
    let p = resume::profile::Profile::parse(&raw).unwrap();
    let places = ProfilePlaces::of(&p);
    assert_eq!(places.location.as_deref(), Some("Springfield, Illinois"));
    assert_eq!(places.recent_role.as_deref(), Some("Springfield, Illinois"));
    // The profile places are never saved with the preferences.
    let v = serde_json::to_value(prefs_with(bengaluru())).unwrap();
    assert!(v.get("profile_places").is_none(), "{v}");
    assert!(serde_json::from_value::<Preferences>(json!({ "profile_places": { "location": "x" } })).is_err());
}

// ------------------------------------------------------------------ the filter and the score

#[test]
fn with_the_profile_fallback_restricted_listings_are_hidden_by_default() {
    let p = prefs_with(bengaluru());
    assert!(!p.filters_nothing(), "the profile fallback can hide listings");
    let (listings, want): (Vec<Listing>, Vec<bool>) = mix().into_iter().unzip();
    let split = filter::apply(listings.clone(), &p);
    let kept: Vec<String> = listings.iter().zip(&want).filter(|(_, k)| **k).map(|(l, _)| l.id.clone()).collect();
    assert_eq!(ids(&split.kept), kept, "hidden: {:?}", split.filtered.iter().map(|f| (&f.listing.id, &f.reasons)).collect::<Vec<_>>());
    for f in &split.filtered {
        assert!(f.reasons.iter().any(|r| r.filter == FilterKind::Eligibility), "{} is hidden as ineligible: {:?}", f.listing.id, f.reasons);
    }
    let berlin = split.filtered.iter().find(|f| f.listing.id == "berlin").unwrap();
    assert_eq!(berlin.reasons[0].message, "On-site in Berlin, Germany");
    let elig = split.active.iter().find(|a| a.kind == FilterKind::Eligibility).expect("the eligibility chip is active");
    assert_eq!(elig.hidden, 4);
    // "Show anyway": hiding off keeps everything.
    let p = Preferences { hide_ineligible: false, ..prefs_with(bengaluru()) };
    assert_eq!(filter::apply(listings, &p).kept.len(), 10);
}

#[test]
fn without_any_known_place_nothing_is_hidden() {
    let (listings, _): (Vec<Listing>, Vec<bool>) = mix().into_iter().unzip();
    let split = filter::apply(listings, &Preferences::default());
    assert_eq!(split.kept.len(), 10);
}

#[test]
fn saved_work_regions_hide_on_site_listings_elsewhere_too() {
    let p = Preferences { work_regions: vec!["DE".into()], profile_places: bengaluru(), ..Default::default() };
    let (listings, _): (Vec<Listing>, Vec<bool>) = mix().into_iter().unzip();
    let kept = ids(&filter::apply(listings, &p).kept);
    assert!(kept.contains(&"berlin".to_string()) && kept.contains(&"eu-only".to_string()), "{kept:?}");
    assert!(!kept.contains(&"in-onsite".to_string()) && !kept.contains(&"us-only".to_string()), "{kept:?}");
}

#[test]
fn location_fit_uses_the_same_regions_as_the_filter() {
    let p = prefs_with(bengaluru());
    for (l, keep) in mix() {
        let f = location_fit(&l, &p);
        if keep {
            assert_eq!(f, 1.0, "{} fits a user in India", l.id);
        } else {
            assert_eq!(f, 0.0, "{} does not fit a user in India", l.id);
        }
    }
    // Unknown regions: on-site is neutral, remote is welcome.
    let p = Preferences::default();
    assert_eq!(location_fit(&listing("berlin", "Berlin, Germany", false, ""), &p), 0.5);
    assert_eq!(location_fit(&listing("us", "Remote (US only)", true, ""), &p), 1.0);
}

// ------------------------------------------------------------------ the API

struct Feed;
impl Sources for Feed {
    fn get(&self, url: &str) -> anyhow::Result<String> {
        if !url.contains("/arbeitnow.json") {
            anyhow::bail!("404");
        }
        let data: Vec<Value> = mix()
            .into_iter()
            .map(|(l, _)| json!({ "title": l.title, "company_name": l.company, "location": l.location, "remote": l.remote, "url": l.url, "description": l.description, "tags": ["React"], "job_types": ["full time"] }))
            .collect();
        Ok(json!({ "data": data }).to_string())
    }
    fn browser(&self, _: &str) -> anyhow::Result<String> {
        anyhow::bail!("no browser")
    }
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The fictional Jordan Sample profile with `location` as basics.location (None: removed).
fn app(root: &Path, location: Option<&str>) -> Router {
    let raw = std::fs::read_to_string(fixtures().join("apply/profile.toml")).unwrap();
    let line = match location {
        Some(l) => format!("location = \"{l}\""),
        None => String::new(),
    };
    let raw = raw.replacen("location = \"Springfield, Illinois\"", &line, 1);
    std::fs::write(root.join("profile.toml"), raw).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(root).unwrap().store)).unwrap();
    state.enable_jobsearch(JobSearchConfig { paths, sources: Arc::new(Feed), endpoints: Endpoints::with_base("https://fixtures.test") }).unwrap();
    router(state)
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    b.body(body).unwrap()
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn result_ids(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = v["results"].as_array().unwrap().iter().map(|l| l["company"].as_str().unwrap().to_string() + "|" + l["location"].as_str().unwrap()).collect();
    out.sort();
    out
}

fn shown_locations(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = v["results"].as_array().unwrap().iter().map(|l| l["location"].as_str().unwrap().to_string()).collect();
    out.sort();
    out
}

#[tokio::test]
async fn get_preferences_says_where_the_regions_come_from() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Some("Bengaluru"));
    let (s, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(s, StatusCode::OK, "{p}");
    assert_eq!(p["saved"], false);
    assert_eq!(p["preferences"]["locations"], json!([]), "nothing is written into the preferences: {p}");
    assert_eq!(p["preferences"]["work_regions"], json!([]));
    assert_eq!(p["work_regions_inferred"], json!(["IN"]), "{p}");
    assert_eq!(p["regions_in_use"], json!({ "codes": ["IN"], "basis": "profile_location", "place": "Bengaluru" }), "{p}");
    // Saved locations win.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "locations": ["Berlin"] })))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert_eq!(p["regions_in_use"], json!({ "codes": ["DE"], "basis": "locations", "place": null }), "{p}");
    // Saved work regions win, and nothing is inferred.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "work_regions": ["GB"] })))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    assert!(p.get("work_regions_inferred").is_none(), "{p}");
    assert_eq!(p["regions_in_use"], json!({ "codes": ["GB"], "basis": "work_regions", "place": null }), "{p}");
}

#[tokio::test]
async fn without_a_profile_location_the_most_recent_role_is_used() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), None);
    let (_, p) = call(&a, req(Method::GET, "/api/preferences", None)).await;
    // Springfield, Illinois is in the US.
    assert_eq!(p["regions_in_use"], json!({ "codes": ["US"], "basis": "recent_role", "place": "Springfield, Illinois" }), "{p}");
}

#[tokio::test]
async fn a_first_search_hides_listings_the_profile_location_cannot_apply_to() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Some("Bengaluru"));
    let (s, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["regions_in_use"]["basis"], "profile_location", "{v}");
    let shown = shown_locations(&v);
    for gone in ["Remote (US only)", "Remote (EU)", "Berlin, Germany", "London"] {
        assert!(!shown.contains(&gone.to_string()), "{gone} is hidden: {shown:?}");
    }
    for kept in ["Bengaluru, India", "Bangalore", "Remote (Worldwide)", "Remote (APAC)", "Remote - India, Singapore", "Pune, India"] {
        assert!(shown.contains(&kept.to_string()), "{kept} is shown: {shown:?}");
    }
    let elig = v["active_filters"].as_array().unwrap().iter().find(|f| f["kind"] == "eligibility").cloned().expect("eligibility is active");
    assert_eq!(elig["hidden"], 4, "{elig}");
    // "Show anyway" for this search: a refilter with hiding off shows all ten.
    let sid = v["search_id"].clone();
    let (s, r) = call(&a, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": { "hide_ineligible": false } })))).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!(r["results"].as_array().unwrap().len(), 10, "{}", result_ids(&r).join("\n"));
    assert_eq!(r["regions_in_use"]["codes"], json!(["IN"]));
}

#[tokio::test]
async fn saved_regions_apply_to_the_next_refilter_and_search() {
    let d = tempfile::tempdir().unwrap();
    let a = app(d.path(), Some("Bengaluru"));
    let (_, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    let sid = v["search_id"].clone();
    // Saved: Germany only. The current results refilter with it, no new search needed.
    let (s, _) = call(&a, req(Method::PUT, "/api/preferences", Some(json!({ "work_regions": ["DE"] })))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, r) = call(&a, req(Method::POST, "/api/jobs/refilter", Some(json!({ "search_id": sid, "filters": {} })))).await;
    let shown = shown_locations(&r);
    assert!(shown.contains(&"Berlin, Germany".to_string()) && shown.contains(&"Remote (EU)".to_string()), "{shown:?}");
    assert!(!shown.contains(&"Bengaluru, India".to_string()), "{shown:?}");
    assert_eq!(r["regions_in_use"]["basis"], "work_regions");
    // And the next search.
    let (_, v) = call(&a, req(Method::POST, "/api/jobs/search", Some(json!({ "q": "frontend" })))).await;
    let shown = shown_locations(&v);
    assert!(shown.contains(&"Berlin, Germany".to_string()) && !shown.contains(&"Remote (US only)".to_string()), "{shown:?}");
}
