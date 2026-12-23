//! Background inbox polling, unchanged by the scheduler: every `every`, one `check` at a time
//! (the check itself shares its lock with the Check inbox button). Each check runs behind a panic
//! boundary (desktop-shell-macos D11): a panicking check is logged and the poller keeps going.

use std::future::Future;
use std::time::Duration;

/// Call `check` every `every`, waiting for each call to finish before the next interval starts.
pub fn spawn_poller<F, Fut>(every: Duration, check: F) -> tokio::task::JoinHandle<()>
where
    F: FnMut() -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let mut check = check;
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(every).await;
            // A panic in one check is logged and the next interval runs as usual (D11).
            if crate::core::crash::catch(check()).await.is_none() {
                eprintln!("a background check panicked; it runs again in {}s", every.as_secs());
            }
        }
    })
}
