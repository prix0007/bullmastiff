//! Secrets in the operating system's keyring (desktop-core-portable D4): the macOS Keychain,
//! Windows Credential Manager or the Linux Secret Service, through the `keyring` crate.
//!
//! - One store per service. The names are the ones every earlier build used
//!   ([`GMAIL_SERVICE`], [`AGGREGATORS_SERVICE`]), with the same accounts (the Gmail address;
//!   `<provider>.<field>` for aggregator keys), so items saved before are still found.
//! - A secret is never written to the database, a file, a log or an export.
//! - `RESUME_FAKE_KEYCHAIN=1` (and `RESUME_FAKE_MAIL=1` for Gmail) use `keyring::mock`, kept per
//!   account in memory: tests never read or write a real keyring item.
//! - Errors are [`SecretError`], whose text is plain copy the HUD can show as is.

use anyhow::Result;
use keyring::Entry;
use std::collections::HashMap;
use std::sync::Mutex;

/// The keyring service of the Gmail app password (account: the Gmail address).
pub const GMAIL_SERVICE: &str = "resume-hud-gmail";
/// The keyring service of the job aggregator keys (accounts: `<provider>.<field>`).
pub const AGGREGATORS_SERVICE: &str = "resume-hud-aggregators";
/// The keyring service of the Anthropic API key (account `api-key`), new in desktop-ai-provider.
pub const ANTHROPIC_SERVICE: &str = "resume-hud-anthropic";
/// What the HUD shows when the keyring refuses access.
pub const DENIED_COPY: &str = "Bullmastiff couldn't use the system keychain. Allow access and try again.";

/// A place secrets are kept, by account name. The service is fixed per store.
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>>;
    fn set(&self, account: &str, secret: &str) -> Result<()>;
    fn delete(&self, account: &str) -> Result<()>;
}

/// An in-memory store for tests that build the API by hand.
#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

impl SecretStore for MemorySecrets {
    fn get(&self, account: &str) -> Result<Option<String>> {
        Ok(lock(&self.0).get(account).cloned())
    }
    fn set(&self, account: &str, secret: &str) -> Result<()> {
        lock(&self.0).insert(account.into(), secret.into());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<()> {
        lock(&self.0).remove(account);
        Ok(())
    }
}

/// A keyring failure, in words a person can act on. Never carries a secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretError {
    /// The user (or a policy) refused access, or the keyring is locked.
    Denied,
    /// The keyring could not be used for another reason (the detail is technical).
    Unavailable(String),
    /// Nothing is saved under that name.
    NotFound,
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SecretError::Denied => f.write_str(DENIED_COPY),
            SecretError::Unavailable(detail) => write!(f, "Your system keychain isn't available right now ({detail}). Try again."),
            SecretError::NotFound => f.write_str("Nothing is saved in your system keychain for this."),
        }
    }
}

impl std::error::Error for SecretError {}

/// macOS codes that mean "refused", which `keyring` reports as a platform failure:
/// errSecUserCanceled, errSecAuthFailed, errSecInteractionNotAllowed.
const MAC_DENIED_CODES: &[&str] = &["-128", "-25293", "-25308"];

/// The plain kind of a `keyring` error.
pub fn map_error(e: keyring::Error) -> SecretError {
    match e {
        keyring::Error::NoEntry => SecretError::NotFound,
        keyring::Error::NoStorageAccess(_) => SecretError::Denied,
        keyring::Error::PlatformFailure(inner) => {
            let debug = format!("{inner:?}");
            if MAC_DENIED_CODES.iter().any(|c| debug.contains(&format!("code: {c}")) || debug.contains(&format!("({c})"))) {
                SecretError::Denied
            } else {
                SecretError::Unavailable(inner.to_string())
            }
        }
        keyring::Error::BadEncoding(_) => SecretError::Unavailable("the saved item is not text".into()),
        other => SecretError::Unavailable(other.to_string()),
    }
}

/// A [`SecretStore`] over the OS keyring (or `keyring::mock`) for one service.
pub struct KeyringSecrets {
    service: &'static str,
    /// Mock entries kept per account: a mock entry holds its secret itself. None for the real
    /// keyring, where an entry is made per call and nothing is cached in memory.
    mock: Option<Mutex<HashMap<String, Entry>>>,
}

impl KeyringSecrets {
    /// The OS keyring. Nothing is read until the first call.
    pub fn new(service: &'static str) -> Self {
        KeyringSecrets { service, mock: None }
    }

    /// `keyring::mock`: in memory, never a real item.
    pub fn mock(service: &'static str) -> Self {
        KeyringSecrets { service, mock: Some(Mutex::new(HashMap::new())) }
    }

    pub fn service(&self) -> &'static str {
        self.service
    }

    pub fn is_mock(&self) -> bool {
        self.mock.is_some()
    }

    /// Tests: the mock's next call for `account` fails with `err` (then it works again).
    /// No effect on the real keyring.
    pub fn mock_fail(&self, account: &str, err: keyring::Error) {
        if let Some(m) = &self.mock {
            let mut entries = lock(m);
            let entry = entries.entry(account.to_string()).or_insert_with(|| self.mock_entry(account));
            if let Some(c) = entry.get_credential().downcast_ref::<keyring::mock::MockCredential>() {
                c.set_error(err);
            }
        }
    }

    fn mock_entry(&self, account: &str) -> Entry {
        let cred = keyring::mock::default_credential_builder().build(None, self.service, account).expect("a mock credential always builds");
        Entry::new_with_credential(cred)
    }

    fn with_entry<T>(&self, account: &str, f: impl FnOnce(&Entry) -> keyring::Result<T>) -> keyring::Result<T> {
        match &self.mock {
            Some(m) => {
                let mut entries = lock(m);
                let entry = entries.entry(account.to_string()).or_insert_with(|| self.mock_entry(account));
                f(entry)
            }
            None => off_the_workers(|| f(&Entry::new(self.service, account)?)),
        }
    }
}

/// Run a keychain call without holding up the server. macOS may ask the person first, and the call
/// waits until they answer: on an async worker thread that froze the whole app (the thread could be
/// the one that polls the network), so the runtime moves its work to another thread meanwhile.
fn off_the_workers<T>(f: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match Handle::try_current() {
        Ok(h) if h.runtime_flavor() == RuntimeFlavor::MultiThread => tokio::task::block_in_place(f),
        _ => f(),
    }
}

impl SecretStore for KeyringSecrets {
    fn get(&self, account: &str) -> Result<Option<String>> {
        match self.with_entry(account, |e| e.get_password()) {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_error(e).into()),
        }
    }
    fn set(&self, account: &str, secret: &str) -> Result<()> {
        self.with_entry(account, |e| e.set_password(secret)).map_err(|e| map_error(e).into())
    }
    fn delete(&self, account: &str) -> Result<()> {
        match self.with_entry(account, |e| e.delete_credential()) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(map_error(e).into()),
        }
    }
}

/// The Gmail app password's store: the OS keyring, or the mock when `fake`.
pub fn gmail_store(fake: bool) -> KeyringSecrets {
    if fake {
        KeyringSecrets::mock(GMAIL_SERVICE)
    } else {
        KeyringSecrets::new(GMAIL_SERVICE)
    }
}

/// The aggregator keys' store: the OS keyring, or the mock when `fake`.
pub fn aggregator_store(fake: bool) -> KeyringSecrets {
    if fake {
        KeyringSecrets::mock(AGGREGATORS_SERVICE)
    } else {
        KeyringSecrets::new(AGGREGATORS_SERVICE)
    }
}

/// The Anthropic API key's store: the OS keyring, or the mock when `fake`.
pub fn anthropic_store(fake: bool) -> KeyringSecrets {
    if fake {
        KeyringSecrets::mock(ANTHROPIC_SERVICE)
    } else {
        KeyringSecrets::new(ANTHROPIC_SERVICE)
    }
}

/// The plain copy for a secret-store failure: the [`SecretError`] text alone when it is one.
pub fn plain(e: &anyhow::Error) -> Option<String> {
    e.downcast_ref::<SecretError>().map(ToString::to_string)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct MacLike(i32);
    impl std::fmt::Display for MacLike {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "mac error {}", self.0)
        }
    }
    impl std::error::Error for MacLike {}

    #[test]
    fn mac_user_cancel_is_denied() {
        // security-framework's Error debug-prints as `Error { code: -128, .. }`.
        #[derive(Debug)]
        #[allow(dead_code)]
        struct Error {
            code: i32,
        }
        impl std::fmt::Display for Error {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                write!(f, "User canceled the operation.")
            }
        }
        impl std::error::Error for Error {}
        assert_eq!(map_error(keyring::Error::PlatformFailure(Box::new(Error { code: -128 }))), SecretError::Denied);
        assert_eq!(map_error(keyring::Error::PlatformFailure(Box::new(Error { code: -25293 }))), SecretError::Denied);
        assert!(matches!(map_error(keyring::Error::PlatformFailure(Box::new(MacLike(-1)))), SecretError::Unavailable(_)));
    }

    #[test]
    fn plain_copy_is_the_secret_error_alone() {
        let e: anyhow::Error = SecretError::Denied.into();
        assert_eq!(plain(&e).as_deref(), Some(DENIED_COPY));
        assert_eq!(plain(&anyhow::anyhow!("other")), None);
    }
}

#[cfg(test)]
mod waiting_tests {
    use super::off_the_workers;
    use std::time::Duration;

    /// One worker, and a keychain prompt nobody has answered: other tasks still run.
    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn an_unanswered_keychain_prompt_does_not_stop_the_server() {
        let (answer, prompt) = std::sync::mpsc::channel::<()>();
        let waiting = tokio::spawn(async move { off_the_workers(|| prompt.recv_timeout(Duration::from_secs(10)).is_ok()) });
        let other = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            answer.send(()).unwrap();
        });
        other.await.unwrap();
        assert!(waiting.await.unwrap(), "the other task ran while the prompt was open");
    }

    #[test]
    fn it_runs_in_place_without_a_multi_thread_runtime() {
        assert_eq!(off_the_workers(|| 1), 1);
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(async { assert_eq!(off_the_workers(|| 2), 2) });
    }
}
