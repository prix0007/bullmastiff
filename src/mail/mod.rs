//! Mail: the Gmail transport (SMTP send, IMAP fetch; secrets in the system keychain), outreach contacts and
//! threads, and reply sentiment. The transport's public items are re-exported here by name, so
//! `crate::mail::Mailer` and friends keep their original paths.

pub mod ai_match;
pub mod company;
pub mod dates;
pub mod flow;
pub mod outreach;
pub mod role;
pub mod sentiment;
pub mod tracking;
pub mod transport;

pub use self::transport::{
    build_message, classify_mail_error, parse_app_mail, parse_incoming, Account, BodyWanted, FakeMailer, GmailMailer, MailErrorCode, MailStep, Mailer, MemorySecrets,
    Outgoing, SecretStore, KEYCHAIN_SERVICE, redact_mail_error,
};
