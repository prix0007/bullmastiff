//! Generated documents other than the resume: outreach emails (compose), recommendation letters
//! (lor), and the application documents (cover letter, answers, interview prep) built from the
//! profile and a JD by [`select`] and [`document`].

pub mod answers;
pub mod compose;
pub mod cover_letter;
pub mod document;
pub mod interview_prep;
pub mod lor;
pub mod render;
pub mod select;

pub use document::{
    check_polish, draft, fact_problem, fact_source, generate, inputs_hash, length_problems, polish_request, validate, word_count, AnswerItem,
    DocKind, DocStatus, Draft, FieldError, GenInput, Generated, GeneratedDocument, GuardReport, PolishOutcome, POLISH_UNAVAILABLE_NO_KEY,
};
pub use select::{select, Evidence, Requirement, Selection};
