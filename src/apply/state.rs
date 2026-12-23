//! The auto-apply state machine (add-auto-apply D6) as data: every allowed (from, event) -> to.
//! The runner moves only through [`allowed`]; a test walks every row.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum St {
    Detecting,
    Opening,
    Filling,
    Review,
    NeedsInput,
    Handoff,
    Submitting,
    Submitted,
    Failed,
    Cancelled,
}

impl St {
    pub const ALL: [St; 10] = [St::Detecting, St::Opening, St::Filling, St::Review, St::NeedsInput, St::Handoff, St::Submitting, St::Submitted, St::Failed, St::Cancelled];

    pub fn as_str(self) -> &'static str {
        match self {
            St::Detecting => "detecting",
            St::Opening => "opening",
            St::Filling => "filling",
            St::Review => "review",
            St::NeedsInput => "needs_input",
            St::Handoff => "handoff",
            St::Submitting => "submitting",
            St::Submitted => "submitted",
            St::Failed => "failed",
            St::Cancelled => "cancelled",
        }
    }

    pub fn terminal(self) -> bool {
        matches!(self, St::Submitted | St::Failed | St::Cancelled)
    }

    /// States the watcher probes in (D5).
    pub fn watched(self) -> bool {
        matches!(self, St::Review | St::NeedsInput | St::Handoff | St::Submitting)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Ev {
    /// The ATS is resolved, the resume exists, Brave is launched and connected.
    Launched,
    LaunchFailed,
    /// Loaded on the target host with the adapter's page markers.
    PageReady,
    /// CAPTCHA, login, MFA, bot check, missing markers or an off-target host.
    Blocker,
    LoadTimeout,
    /// Filled with no blocking field left.
    Clean,
    /// Filled (or changed) with blocking fields.
    Blocking,
    /// `POST rescan` (Continue) with the blocker gone.
    BlockerGone,
    /// `POST submit` passed the D19 checks.
    Submit,
    /// Confirmation markers after the app's click (or after a hand-off that followed it).
    Confirmed,
    /// Confirmation markers and the app never clicked submit.
    ConfirmedByUser,
    /// The site's validation errors after the click, some mapped to fields.
    SiteErrorsMapped,
    /// The site's validation errors, none mapped to a field.
    SiteErrorsUnmapped,
    NoConfirmation,
    Cancel,
    Expired,
    BrowserClosed,
    Internal,
    /// A multi-step form's page is done and Next was clicked (apply-agent A6).
    NextPage,
}

#[derive(Clone, Copy, Debug)]
pub enum From {
    One(St),
    Any(&'static [St]),
}

const NON_TERMINAL: &[St] = &[St::Detecting, St::Opening, St::Filling, St::Review, St::NeedsInput, St::Handoff, St::Submitting];
const CANCELLABLE: &[St] = &[St::Detecting, St::Opening, St::Filling, St::Review, St::NeedsInput, St::Handoff];
const REVIEWING: &[St] = &[St::Review, St::NeedsInput];

/// D6, row by row.
pub const TABLE: &[(From, Ev, St)] = &[
    (From::One(St::Detecting), Ev::Launched, St::Opening),
    (From::One(St::Detecting), Ev::LaunchFailed, St::Failed),
    (From::One(St::Opening), Ev::PageReady, St::Filling),
    (From::One(St::Opening), Ev::Blocker, St::Handoff),
    (From::One(St::Opening), Ev::LoadTimeout, St::Failed),
    (From::One(St::Filling), Ev::Clean, St::Review),
    (From::One(St::Filling), Ev::Blocking, St::NeedsInput),
    (From::One(St::Filling), Ev::Blocker, St::Handoff),
    (From::Any(REVIEWING), Ev::Clean, St::Review),
    (From::Any(REVIEWING), Ev::Blocking, St::NeedsInput),
    (From::Any(REVIEWING), Ev::Blocker, St::Handoff),
    (From::One(St::Handoff), Ev::BlockerGone, St::Filling),
    (From::One(St::Handoff), Ev::Blocker, St::Handoff),
    (From::One(St::Review), Ev::Submit, St::Submitting),
    // apply-agent A6: a multi-step form's page is done; Next was clicked, the next page is read.
    (From::One(St::Review), Ev::NextPage, St::Filling),
    (From::One(St::Submitting), Ev::Confirmed, St::Submitted),
    (From::One(St::Submitting), Ev::SiteErrorsMapped, St::NeedsInput),
    (From::One(St::Submitting), Ev::SiteErrorsUnmapped, St::Review),
    (From::One(St::Submitting), Ev::Blocker, St::Handoff),
    (From::One(St::Submitting), Ev::NoConfirmation, St::Failed),
    (From::Any(&[St::Review, St::NeedsInput, St::Handoff]), Ev::ConfirmedByUser, St::Submitted),
    (From::One(St::Handoff), Ev::Confirmed, St::Submitted),
    (From::Any(CANCELLABLE), Ev::Cancel, St::Cancelled),
    (From::Any(CANCELLABLE), Ev::Expired, St::Cancelled),
    (From::One(St::Submitting), Ev::Expired, St::Failed),
    (From::Any(NON_TERMINAL), Ev::BrowserClosed, St::Failed),
    (From::Any(NON_TERMINAL), Ev::Internal, St::Failed),
];

/// Where `ev` takes a session in `from`, or None when D6 doesn't allow it.
pub fn allowed(from: St, ev: Ev) -> Option<St> {
    TABLE.iter().find(|(f, e, _)| *e == ev && matches!(f, From::One(s) if *s == from) || *e == ev && matches!(f, From::Any(ss) if ss.contains(&from))).map(|(_, _, to)| *to)
}
