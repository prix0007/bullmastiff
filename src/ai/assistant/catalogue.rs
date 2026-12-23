//! The tutorials the assistant may start (`tutorial.start`, assistant-full-coverage C2): the
//! HUD's catalogue ids and titles (`frontend/src/tutorials/catalogue`). A Vitest test checks this
//! list against the HUD's, so a tutorial added there must be added here.

pub const TUTORIALS: &[(&str, &str)] = &[
    ("welcome", "Welcome tour"),
    ("jobs-search", "Search and rank jobs"),
    ("palette", "Command palette (⌘K)"),
    ("jobs-feedback", "Save, dismiss and teach the ranking"),
    ("jobs-preferences", "Preferences from Jobs"),
    ("jobs-rerank", "Rank with Claude before results"),
    ("jobs-filters", "Filter your results"),
    ("jobs-portals", "Job portals and Also search on"),
    ("jobs-save-search", "Save this search"),
    ("jobs-to-resume", "From a job to a resume"),
    ("bell", "Notifications bell"),
    ("pipeline-board", "Track applications on the board"),
    ("first-resume", "Tailor your first resume"),
    ("resumes-link", "Build from a job link"),
    ("resumes-brief", "Describe the resume you want"),
    ("resumes-result", "Missions, Activity and the result"),
    ("resumes-ats", "The ATS score and gaps"),
    ("resumes-edit", "Edit the resume text"),
    ("resumes-pdf", "The PDF viewer"),
    ("resumes-assistant", "Ask the assistant about a resume"),
    ("resumes-generators", "Cover letter, answers and interview prep"),
    ("resumes-batch", "Batch builds from a file"),
    ("resumes-documents", "Find and copy your documents"),
    ("resumes-auto-apply", "Auto-apply to a listing"),
    ("resumes-filter", "Filter your missions"),
    ("outreach", "Outreach"),
    ("inbox", "Inbox"),
    ("letters", "Recommendation letters"),
    ("settings-account", "Settings → Account"),
    ("settings-profile", "Settings → Profile"),
    ("settings-connections", "Settings → Connections"),
    ("settings-sources", "Settings → Job sources"),
    ("settings-preferences", "Settings → Preferences"),
    ("settings-saved", "Settings → Saved searches"),
    ("settings-learning", "Settings → Learning"),
    ("settings-resume", "Settings → Resume defaults"),
    ("settings-privacy", "Settings → Privacy & data"),
    ("settings-profile-sources", "Your links and resume"),
    ("first-run-setup", "Replay first-run setup"),
    ("assistant-intro", "Meet your assistant"),
    ("assistant-act", "Let the assistant act for you"),
    ("letters-assistant", "Improve a letter with the assistant"),
    ("profile-assistant", "Improve your profile with the assistant"),
];

/// The tutorial's title, when `id` is one.
pub fn tutorial(id: &str) -> Option<&'static str> {
    TUTORIALS.iter().find(|(i, _)| *i == id).map(|(_, t)| *t)
}
