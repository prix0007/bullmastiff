//! Core resume engine: the profile and its edits, the user's links and resume import, per-resume overrides, keyword analysis,
//! tailoring, LaTeX rendering, the build engine, and the eval helpers.

pub mod build_options;
pub mod crash;
pub mod dirs;
pub mod engine;
pub mod evalkit;
pub mod headline;
pub mod evals;
pub mod keywords;
pub mod latex;
pub mod latex_warmup;
pub mod overrides;
pub mod pdf_check;
pub mod pdf_text;
pub mod profile;
pub mod profile_edit;
pub mod profile_sources;
pub mod release;
pub mod resources;
pub mod resume_import;
pub mod secrets;
pub mod sources;
pub mod summary_fit;
pub mod system;
pub mod tailor;
pub mod tools;
