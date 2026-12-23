//! Job matching: the staged pipeline of Phase 2 (docs/plans/hud-v2.plan.md).
//!
//! - [`preferences`]: the user's hard filters and soft weights (stored in the store's settings).
//! - [`filter`] (stage 1): removes listings that break a hard filter and says which one.
//! - [`semantic`] (stage 2): TF-IDF cosine between a listing and the profile (deterministic).
//! - [`features`] (stage 3): 8 features per listing, each in [0, 1].
//! - [`score`]: the weighted 0-100 score and the ranking; [`explain`]: "why this ranks".
//!
//! - [`rerank`] (stage 4, optional, off by default): the configured Claude provider reorders the
//!   top N with guarded one-line reasons; any failure keeps the stage-3 order.
//!
//! [`crate::jobs::jobsearch::rank`] runs stages 1-3; the Jobs API runs stage 4 on request.

pub mod eligibility;
pub mod explain;
pub mod facets;
pub mod features;
pub mod filter;
pub mod preferences;
pub mod query;
pub mod rerank;
pub mod score;
pub mod semantic;
pub mod synonyms;
