//! Module layout: `src/` is grouped by domain (core, jobs, matching, generate, ai, store, mail,
//! api). The old flat paths (`resume::engine`, `resume::fetch`, ...) stay available as re-exports,
//! so each check below asserts that the domain path and the flat path name the same item.

use std::any::TypeId;

/// Both paths must name the same type.
macro_rules! same_type {
    ($new:ty, $old:ty) => {
        assert_eq!(TypeId::of::<$new>(), TypeId::of::<$old>(), "{} != {}", stringify!($new), stringify!($old));
    };
}

/// Both paths must resolve to a function with this signature. (Function addresses aren't
/// guaranteed unique, so they aren't compared; the type checks above cover the re-exports.)
macro_rules! same_fn {
    ($new:path, $old:path, $sig:ty) => {
        let _: $sig = $new;
        let _: $sig = $old;
    };
}

#[test]
fn core_modules_live_under_core_and_keep_their_flat_paths() {
    same_type!(resume::core::profile::Profile, resume::profile::Profile);
    same_type!(resume::core::profile_edit::Op, resume::profile_edit::Op);
    same_type!(resume::core::overrides::Overrides, resume::overrides::Overrides);
    same_type!(resume::core::tailor::Selection, resume::tailor::Selection);
    same_fn!(resume::core::latex::escape, resume::latex::escape, fn(&str) -> String);
    assert_eq!(resume::core::latex::escape("R&D 100%"), resume::latex::escape("R&D 100%"));
    same_type!(resume::core::keywords::Lexicon, resume::keywords::Lexicon);
    same_type!(resume::core::engine::Engine, resume::engine::Engine);
    same_type!(resume::core::evals::Check, resume::evals::Check);
    same_fn!(resume::core::evalkit::ndcg_at_k, resume::evalkit::ndcg_at_k, fn(&[u8], usize) -> f64);
    assert_eq!(resume::core::evalkit::ndcg_at_k(&[1, 3, 2], 3), resume::evalkit::ndcg_at_k(&[1, 3, 2], 3));
}

#[test]
fn job_modules_live_under_jobs_and_keep_their_flat_paths() {
    same_type!(resume::jobs::fetch::JobPosting, resume::fetch::JobPosting);
    same_type!(resume::jobs::batch::ParsedLinks, resume::batch::ParsedLinks);
    assert_eq!(resume::jobs::batch::MAX_BATCH_LINKS, resume::batch::MAX_BATCH_LINKS);
    same_type!(resume::jobs::jobsearch::Listing, resume::jobsearch::Listing);
}

#[test]
fn generation_modules_live_under_generate_and_keep_their_flat_paths() {
    same_type!(resume::generate::compose::EmailFacts, resume::compose::EmailFacts);
    same_type!(resume::generate::lor::Recommender, resume::lor::Recommender);
}

#[test]
fn mail_modules_live_under_mail_and_keep_their_flat_paths() {
    same_type!(resume::mail::transport::Outgoing, resume::mail::Outgoing);
    assert_eq!(resume::mail::transport::KEYCHAIN_SERVICE, resume::mail::KEYCHAIN_SERVICE);
    same_type!(resume::mail::outreach::Contact, resume::outreach::Contact);
    same_type!(resume::mail::sentiment::Sentiment, resume::sentiment::Sentiment);
}

#[test]
fn api_modules_live_under_api_and_keep_their_flat_paths() {
    same_type!(resume::api::server::AppState, resume::server::AppState);
    same_type!(resume::api::editor_api::EditorState, resume::editor_api::EditorState);
    same_type!(resume::api::outreach_api::OutreachConfig, resume::outreach_api::OutreachConfig);
    same_fn!(resume::api::lor_api::routes, resume::lor_api::routes, fn() -> axum::Router<resume::server::AppState>);
    same_type!(resume::api::jobsearch_api::JobSearchState, resume::jobsearch_api::JobSearchState);
    same_type!(resume::api::account_api::Account, resume::account_api::Account);
}

#[test]
fn resume_chat_lives_under_ai_and_keeps_its_flat_path() {
    same_type!(resume::ai::assist::ChatMsg, resume::assist::ChatMsg);
    same_type!(resume::ai::assist::RawProposal, resume::assist::RawProposal);
}

#[test]
fn the_application_tracker_lives_under_store_and_keeps_its_flat_path() {
    same_type!(resume::store::tracker::Event, resume::tracker::Event);
    same_type!(resume::store::tracker::Status, resume::tracker::Status);
    assert_eq!(resume::store::tracker::MAX_EVENTS, resume::tracker::MAX_EVENTS);
}

#[test]
fn matching_has_a_module_reserved_for_phase_2() {
    #[allow(unused_imports)]
    use resume::matching;
}
