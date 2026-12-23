//! Reply sentiment: a transparent, cue-based classifier (every label lists the phrases that drove it),
//! plus pipeline-level summaries.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Label {
    Interview,
    Positive,
    #[default]
    Neutral,
    AutoReply,
    Rejection,
}

impl Label {
    pub fn as_str(self) -> &'static str {
        match self {
            Label::Interview => "interview",
            Label::Positive => "positive",
            Label::Neutral => "neutral",
            Label::AutoReply => "auto_reply",
            Label::Rejection => "rejection",
        }
    }
    /// Typical score of a label, used for pipeline averages.
    pub fn typical_score(self) -> f64 {
        match self {
            Label::Interview => 0.9,
            Label::Positive => 0.5,
            Label::Neutral | Label::AutoReply => 0.0,
            Label::Rejection => -0.9,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Sentiment {
    pub label: Label,
    /// -1 (rejection) .. 1 (interview).
    pub score: f64,
    /// Phrases that drove the label.
    pub cues: Vec<String>,
}

const AUTO: &[&str] = &[
    "out of the office", "out of office", "automatic reply", "auto-reply", "autoreply", "auto reply",
    "limited access to email", "currently away", "on leave until", "away from my desk",
];
/// Unambiguous rejection phrases: one is enough.
pub const REJECTION: &[&str] = &[
    "not moving forward", "not be moving forward", "other candidates", "position has been filled",
    "role has been filled", "filled the position", "filled the role", "decided not to", "regret to inform",
    "not a fit", "not the right fit", "closed the role", "role is closed", "no longer hiring", "no longer considering",
    "will not be proceeding", "not be proceeding", "pursue other candidates", "moved forward with another",
];
/// Words that often appear in rejections but also in friendly replies ("unfortunately I'm traveling"):
/// they only count as a rejection when two or more appear.
pub const WEAK_REJECTION: &[&str] = &["unfortunately", "decline", "regret", "not proceed", "pursue other", "at this time"];
const INTERVIEW: &[&str] = &[
    "interview", "interviews", "call", "chat", "availability", "available", "calendly", "schedule", "set up a time",
    "time slot", "phone screen", "next steps", "zoom", "google meet", "meet with", "hop on", "speak with", "talk more",
];
const POSITIVE: &[&str] = &[
    "great", "impressive", "interested", "excited", "love", "looks great", "forwarding", "forwarded", "pass along",
    "passed along", "hiring manager", "thanks for reaching out", "thank you for reaching out", "keep in touch", "strong background",
];
const NEGATORS: &[&str] = &["not", "no", "unable", "cannot", "can't", "won't", "don't", "never"];

fn tokens(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '-'))
        .filter(|t| !t.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Token positions where `phrase` occurs as whole words.
fn find_phrase(toks: &[String], phrase: &str) -> Vec<usize> {
    let p = tokens(phrase);
    if p.is_empty() || p.len() > toks.len() {
        return vec![];
    }
    (0..=toks.len() - p.len()).filter(|&i| toks[i..i + p.len()] == p[..]).collect()
}

fn negated(toks: &[String], at: usize) -> bool {
    toks[at.saturating_sub(4)..at].iter().any(|t| NEGATORS.contains(&t.as_str()))
}

pub fn classify(text: &str) -> Sentiment {
    let toks = tokens(text);
    let hits = |list: &[&str], check_negation: bool| -> Vec<String> {
        list.iter()
            .filter(|cue| find_phrase(&toks, cue).into_iter().any(|at| !check_negation || !negated(&toks, at)))
            .map(|c| c.to_string())
            .collect()
    };
    let auto = hits(AUTO, false);
    if !auto.is_empty() {
        return Sentiment { label: Label::AutoReply, score: 0.0, cues: auto };
    }
    let strong = hits(REJECTION, false);
    let weak = hits(WEAK_REJECTION, false);
    let int = hits(INTERVIEW, true);
    let pos = hits(POSITIVE, true);
    let is_rejection = !strong.is_empty() || weak.len() >= 2;
    let rej: Vec<String> = strong.into_iter().chain(weak).collect();
    if is_rejection && rej.len() >= int.len() {
        let score = (-0.6 - 0.1 * rej.len() as f64).max(-1.0);
        return Sentiment { label: Label::Rejection, score, cues: rej };
    }
    if !int.is_empty() {
        let score = (0.6 + 0.1 * int.len() as f64).min(1.0);
        return Sentiment { label: Label::Interview, score, cues: int };
    }
    if !pos.is_empty() {
        let score = (0.3 + 0.1 * pos.len() as f64).min(0.6);
        return Sentiment { label: Label::Positive, score, cues: pos };
    }
    Sentiment { label: Label::Neutral, score: 0.0, cues: vec![] }
}

/// One contacted application, for pipeline maths.
#[derive(Clone, Debug)]
pub struct ReplyFact {
    pub app_id: String,
    pub sent_ms: u64,
    pub reply_ms: Option<u64>,
    pub label: Option<Label>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct PipelineSentiment {
    pub contacted: usize,
    pub replied: usize,
    pub response_rate: f64,
    pub by_label: BTreeMap<String, usize>,
    pub median_hours_to_reply: Option<f64>,
    /// Mean typical score of replies (-1..1); 0 when nobody replied.
    pub net_sentiment: f64,
}

pub fn pipeline_summary(facts: &[ReplyFact]) -> PipelineSentiment {
    let contacted = facts.len();
    let replied: Vec<&ReplyFact> = facts.iter().filter(|f| f.reply_ms.is_some()).collect();
    let mut by_label = BTreeMap::new();
    for f in &replied {
        *by_label.entry(f.label.unwrap_or_default().as_str().to_string()).or_insert(0) += 1;
    }
    let mut hours: Vec<f64> = replied
        .iter()
        .map(|f| f.reply_ms.unwrap().saturating_sub(f.sent_ms) as f64 / 3_600_000.0)
        .collect();
    hours.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let median = match hours.len() {
        0 => None,
        n if n % 2 == 1 => Some(hours[n / 2]),
        n => Some((hours[n / 2 - 1] + hours[n / 2]) / 2.0),
    };
    let net = if replied.is_empty() {
        0.0
    } else {
        replied.iter().map(|f| f.label.unwrap_or_default().typical_score()).sum::<f64>() / replied.len() as f64
    };
    PipelineSentiment {
        contacted,
        replied: replied.len(),
        response_rate: if contacted == 0 { 0.0 } else { replied.len() as f64 / contacted as f64 },
        by_label,
        median_hours_to_reply: median,
        net_sentiment: net,
    }
}
