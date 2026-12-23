//! Command-line tasks that are more than a few lines in `main.rs` (desktop-core-portable):
//! [`migrate`] (`resume migrate-data`, also behind `POST /api/migrate`). `resume doctor` prints
//! [`crate::core::system`]'s report.

pub mod migrate;
