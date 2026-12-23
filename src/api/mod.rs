//! HTTP API (axum): the server and embedded HUD, plus one router per area (editor, outreach,
//! letters, the documents library, job search, job preferences, account, generators, tutorials, profile sources and resume import).

pub mod account_api;
pub mod ai_api;
pub mod ai_usage_api;
pub mod apply_api;
pub mod build_options_api;
pub mod aggregators_api;
pub mod companies_api;
pub mod desktop_api;
pub mod editor_api;
pub mod feedback_api;
pub mod fetch_fallback_api;
pub mod gate_versions;
pub mod generate_api;
pub mod jobfilters_api;
pub mod jobsmore_api;
pub mod jobsearch_api;
pub mod library_api;
pub mod licenses_api;
pub mod lor_api;
pub mod ui;
pub mod outreach_api;
pub mod portals_api;
pub mod preferences_api;
pub mod privacy_api;
pub mod scheduler_api;
pub mod server;
pub mod setup_api;
pub mod sources_api;
pub mod system_api;
pub mod tools_api;
pub mod mission_mail_api;
pub mod tracking_api;
pub mod tutorials_api;
pub mod assistant_api;
pub mod assistant_jobs;
