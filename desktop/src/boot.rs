//! The boot page's state and its answers (design D2): `get_server_url` resolves with the
//! one-time session URL once the server is bound, or rejects with the start error.

/// Where the in-process server is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BootState {
    Starting,
    Ready { url: String },
    Failed { reason: String },
}

/// The boot command's answer: None while starting (wait for a change), else the URL or the error.
pub fn reply(state: &BootState) -> Option<Result<String, String>> {
    match state {
        BootState::Starting => None,
        BootState::Ready { url } => Some(Ok(url.clone())),
        BootState::Failed { reason } => Some(Err(reason.clone())),
    }
}

/// A start error as one plain line for the boot page: the context chain, capped at 400 characters.
pub fn reason(e: &anyhow::Error) -> String {
    let full = format!("{e:#}");
    let line = full.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= 400 {
        line
    } else {
        let mut s: String = line.chars().take(399).collect();
        s.push('…');
        s
    }
}
