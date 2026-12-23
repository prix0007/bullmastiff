//! The learning loop of Phase 3 (docs/plans/hud-v2.plan.md).
//!
//! - [`feedback`]: feedback events (save, dismiss, build, apply, interview, offer, reject), each
//!   with a snapshot of the listing's 8 feature values, and the labels used for training.
//! - [`logreg`]: a deterministic, L2-regularised logistic regression over the 8 features.
//! - [`auc`]: rank-based AUC (ties count half).
//! - [`gate`]: the E4 gate (chronological 70/30 split; at least 30 events, both classes, and an
//!   AUC gain of at least 0.03 over the hand weights) that decides whether the model is used.
//! - [`model`]: the weights in use, the "Use learned ranking" switch and retraining.
//!
//! Nothing here generates text or touches the profile: events hold ids, a kind, numbers and a
//! time, and the model is 8 weights and a bias.

pub mod auc;
pub mod feedback;
pub mod gate;
pub mod logreg;
pub mod model;
