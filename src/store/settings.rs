//! The local account (was `data/account.json`) and key/value settings (`data/settings.json`,
//! `data/mail.json`, `data/watchlist.txt`), and the job preferences.

use crate::account_api::Account;
use crate::matching::preferences::Preferences;
use crate::tracker::now_ms;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

pub struct AccountRepo<'a> {
    conn: &'a Connection,
}

impl<'a> AccountRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        AccountRepo { conn }
    }

    /// The saved account. `setup_done` is true unless [`SETUP_PENDING_KEY`] is set: an account
    /// saved before desktop-first-run (which never wrote the key) counts as set up.
    pub fn get(&self) -> Result<Option<Account>> {
        let row = self
            .conn
            .query_row("SELECT name, email, tour_done FROM account WHERE id = 1", [], |r| {
                Ok(Account { name: r.get(0)?, email: r.get(1)?, tour_done: r.get(2)?, setup_done: true })
            })
            .optional()?;
        let Some(mut a) = row else { return Ok(None) };
        a.setup_done = !setup_pending(self.conn)?;
        Ok(Some(a))
    }

    /// Save the account (there is only ever one) and its setup flag, in one transaction. A done
    /// setup removes the pending key, so a set-up folder holds no first-run setting at all.
    pub fn put(&self, a: &Account) -> Result<()> {
        super::atomically(self.conn, || {
            self.conn.execute(
                "INSERT INTO account (id, name, email, tour_done) VALUES (1, ?1, ?2, ?3)
                 ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email, tour_done = excluded.tour_done",
                params![a.name, a.email, a.tour_done],
            )?;
            let settings = Settings::new(self.conn);
            if a.setup_done {
                settings.remove(SETUP_PENDING_KEY)?;
            } else {
                settings.set(SETUP_PENDING_KEY, &Value::Bool(true))?;
            }
            Ok(())
        })
    }
}

/// Set (to true) while a new account's first-run setup is unfinished (desktop-first-run D8).
/// Absent means done: data folders from before the setup existed never have it.
pub const SETUP_PENDING_KEY: &str = "first_run.pending";

fn setup_pending(conn: &Connection) -> Result<bool> {
    Ok(Settings::new(conn).get(SETUP_PENDING_KEY)?.and_then(|v| v.as_bool()).unwrap_or(false))
}

pub struct Settings<'a> {
    conn: &'a Connection,
}

impl<'a> Settings<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Settings { conn }
    }

    pub fn get(&self, key: &str) -> Result<Option<Value>> {
        let raw: Option<String> = self.conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
    }

    pub fn set(&self, key: &str, value: &Value) -> Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value, updated_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_ms = excluded.updated_ms",
            params![key, serde_json::to_string(value)?, now_ms()],
        )?;
        Ok(())
    }

    /// A typed setting (e.g. the mail settings struct).
    pub fn get_as<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        Ok(self.get(key)?.map(serde_json::from_value).transpose()?)
    }

    pub fn set_as<T: Serialize>(&self, key: &str, value: &T) -> Result<()> {
        self.set(key, &serde_json::to_value(value)?)
    }

    /// Remove a setting. False when it wasn't set.
    pub fn remove(&self, key: &str) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM settings WHERE key = ?1", [key])? > 0)
    }

    pub fn all(&self) -> Result<BTreeMap<String, Value>> {
        let mut stmt = self.conn.prepare("SELECT key, value FROM settings ORDER BY key")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        rows.map(|row| {
            let (k, v) = row?;
            Ok((k, serde_json::from_str(&v)?))
        })
        .collect()
    }
}

/// The company watchlist: free text, one board per line (was `data/watchlist.txt`). The text is
/// kept as typed (it reads back the same); its boards are the `watched` companies (job-index D1).
pub struct Watchlist<'a> {
    conn: &'a Connection,
    settings: Settings<'a>,
}

const WATCHLIST_KEY: &str = "watchlist";

impl<'a> Watchlist<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Watchlist { conn, settings: Settings::new(conn) }
    }

    /// The saved text ("" when none).
    pub fn get(&self) -> Result<String> {
        Ok(self.settings.get_as::<String>(WATCHLIST_KEY)?.unwrap_or_default())
    }

    /// Save the text and mark its boards watched in the company list (added as the user's when
    /// missing), in one transaction.
    pub fn set(&self, text: &str) -> Result<()> {
        super::atomically(self.conn, || {
            self.settings.set_as(WATCHLIST_KEY, &text)?;
            self.sync()
        })
    }

    /// Mark the saved text's boards watched (and only those).
    pub fn sync(&self) -> Result<()> {
        let boards: Vec<(String, String)> = crate::jobsearch::parse_watchlist(&self.get()?)
            .boards
            .iter()
            .filter_map(|b| b.label().split_once(':').map(|(a, s)| (a.to_string(), s.to_string())))
            .collect();
        super::companies::Companies::new(self.conn).sync_watched(&boards, now_ms())
    }
}

/// The user's job preferences (hard filters and soft weights), one JSON settings value.
pub struct PreferencesRepo<'a> {
    settings: Settings<'a>,
}

const PREFERENCES_KEY: &str = "preferences";

impl<'a> PreferencesRepo<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        PreferencesRepo { settings: Settings::new(conn) }
    }

    /// The saved preferences. None when nothing is saved, or when the saved value no longer reads
    /// as preferences (another schema): searches then run with the defaults instead of failing.
    pub fn get(&self) -> Result<Option<Preferences>> {
        Ok(self.settings.get(PREFERENCES_KEY)?.and_then(|v| serde_json::from_value::<Preferences>(v).ok()))
    }

    /// The saved preferences as stored (None: nothing saved). A partial object is allowed: the
    /// fields it leaves out take the defaults (harden-assistant H7, see [`get_over`](Self::get_over)).
    pub fn get_raw(&self) -> Result<Option<Value>> {
        self.settings.get(PREFERENCES_KEY)
    }

    /// The saved fields over `base` (the effective defaults), so a field never saved (the rerank
    /// switch, say) keeps its default. None when nothing is saved or it no longer reads.
    pub fn get_over(&self, base: &Preferences) -> Result<Option<Preferences>> {
        let Some(Value::Object(saved)) = self.get_raw()? else { return self.get() };
        let mut merged = match serde_json::to_value(base)? {
            Value::Object(m) => m,
            _ => return self.get(),
        };
        merged.extend(saved);
        Ok(serde_json::from_value::<Preferences>(Value::Object(merged)).ok())
    }

    /// Save some preference fields as they are (a JSON object of already validated values):
    /// refused unless the object reads as preferences.
    pub fn set_raw(&self, v: &Value) -> Result<()> {
        if !v.is_object() || serde_json::from_value::<Preferences>(v.clone()).is_err() {
            anyhow::bail!("not job preferences");
        }
        self.settings.set(PREFERENCES_KEY, v)
    }

    /// Save already validated preferences ([`Preferences::validate`]).
    pub fn set(&self, p: &Preferences) -> Result<()> {
        self.settings.set_as(PREFERENCES_KEY, p)
    }

    /// Forget the saved preferences (searches use the defaults again). True when some were saved.
    pub fn clear(&self) -> Result<bool> {
        self.settings.remove(PREFERENCES_KEY)
    }
}
