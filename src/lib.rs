//! Resume tailoring engine: profile + JD -> tailored LaTeX/PDF, ATS report, and application tracking.
//!
//! `src/` is grouped by domain: [`core`] (profile, tailoring, LaTeX, build engine, evals),
//! [`jobs`] (fetching and searching postings), [`matching`] (Phase 2), [`generate`] (emails and
//! letters), [`mail`] (transport, outreach, sentiment), [`ai`] (model providers and the resume
//! chat), [`store`] (SQLite and the tracker), [`api`] (the HTTP server and routers) and [`agent`]
//! (the MCP server, `resume mcp`).

pub mod core;
pub mod jobs;
pub mod matching;
pub mod learning;
pub mod scheduler;
pub mod generate;
pub mod mail;
pub mod ai;
pub mod store;
pub mod api;
pub mod agent;
pub mod apply;
pub mod app;
pub mod cli;

// Flat paths kept as re-exports: main.rs, the tests and the modules themselves still import
// through them (`crate::engine`, `crate::tracker`, ...), so they must stay until those move.
// The `core` domain shadows the standard `core` crate only at the crate root (this file, and
// `#[macro_export]` macros expanded here): write `::core::` there. Submodules are unaffected.
pub use crate::core::{build_options, dirs, engine, evalkit, evals, keywords, latex, latex_warmup, overrides, profile, profile_edit, profile_sources, resources, resume_import, sources, tailor};
pub use crate::jobs::{batch, fetch, jobsearch, portals};
pub use crate::generate::{compose, lor};
pub use crate::mail::{outreach, sentiment};
pub use crate::api::{account_api, ai_api, apply_api, build_options_api, companies_api, editor_api, feedback_api, gate_versions, generate_api, jobfilters_api, jobsearch_api, jobsmore_api, library_api, lor_api, mission_mail_api, outreach_api, portals_api, preferences_api, privacy_api, scheduler_api, server, setup_api, sources_api, tracking_api, tutorials_api, ui};
pub use crate::ai::assist;
pub use crate::store::tracker;
pub use crate::api::assistant_api;
