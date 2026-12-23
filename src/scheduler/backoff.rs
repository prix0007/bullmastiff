//! Per-source backoff for saved searches: a source that failed is skipped for the search's
//! interval × 2^(failures − 1), at most 24 hours; one success resets it.

use super::clock::DAY_MS;

/// The longest a failing source is skipped.
pub const MAX_BACKOFF_MS: u64 = DAY_MS;

/// How long to skip a source after its `failures`-th failure in a row (`failures` ≥ 1).
pub fn delay_ms(interval_ms: u64, failures: u32) -> u64 {
    let doublings = failures.saturating_sub(1).min(32);
    interval_ms.saturating_mul(1u64 << doublings).min(MAX_BACKOFF_MS)
}
