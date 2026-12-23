//! Stage 2 of the matching pipeline: TF-IDF cosine similarity between texts (a listing and the
//! profile, or a listing title and the profile's titles). Pure Rust, deterministic, offline: the
//! same texts always give the same numbers, and nothing leaves the machine.
//!
//! IDF is smoothed (`ln((1 + n) / (1 + df)) + 1`), so it is always positive and a word that is in
//! one text but missing from the corpus still counts against the similarity.

use std::collections::{BTreeMap, HashMap, HashSet};

/// A sparse, L2-normalised TF-IDF vector (sorted keys, so iteration is deterministic).
pub type Vector = BTreeMap<String, f64>;

/// Words too common in job text to say anything about fit.
const STOP: &[&str] = &[
    "a", "an", "and", "the", "of", "to", "in", "on", "or", "as", "at", "by", "we", "it", "is", "be", "for", "with", "you", "your", "our", "are",
    "will", "that", "this", "have", "has", "from", "about", "who", "what", "us", "can", "all", "any", "more", "other", "into", "also", "their",
    "they", "them", "if", "do", "e", "g", "i", "etc", "an", "s",
];

/// Spelling variants folded into one word before tokenising.
const VARIANTS: &[(&str, &str)] = &[
    ("front-end", "frontend"),
    ("front end", "frontend"),
    ("back-end", "backend"),
    ("back end", "backend"),
    ("full-stack", "fullstack"),
    ("full stack", "fullstack"),
    ("sr.", "senior"),
    ("jr.", "junior"),
];

/// Lower-cased text with spelling variants folded ("Front-end" -> "frontend").
pub fn normalize(text: &str) -> String {
    let mut t = text.to_lowercase();
    for (from, to) in VARIANTS {
        if t.contains(from) {
            t = t.replace(from, to);
        }
    }
    t
}

/// Content words: lower case, `+` and `#` kept ("c++", "c#"), stop words dropped.
pub fn words(text: &str) -> Vec<String> {
    normalize(text)
        .split(|c: char| !(c.is_alphanumeric() || c == '+' || c == '#'))
        .filter(|w| !w.is_empty() && !STOP.contains(w) && !w.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_string)
        .collect()
}

/// IDF weights fitted on a corpus.
#[derive(Clone, Debug, Default)]
pub struct Tfidf {
    docs: usize,
    df: HashMap<String, usize>,
}

impl Tfidf {
    pub fn fit(corpus: &[&str]) -> Self {
        let mut df: HashMap<String, usize> = HashMap::new();
        for doc in corpus {
            for w in words(doc).into_iter().collect::<HashSet<_>>() {
                *df.entry(w).or_default() += 1;
            }
        }
        Tfidf { docs: corpus.len(), df }
    }

    pub fn idf(&self, word: &str) -> f64 {
        let df = self.df.get(word).copied().unwrap_or(0) as f64;
        ((1.0 + self.docs as f64) / (1.0 + df)).ln() + 1.0
    }

    /// Sub-linear TF (`1 + ln tf`) times IDF, L2-normalised. Empty text gives an empty vector.
    pub fn vector(&self, text: &str) -> Vector {
        let mut tf: BTreeMap<String, f64> = BTreeMap::new();
        for w in words(text) {
            *tf.entry(w).or_default() += 1.0;
        }
        let mut v: Vector = tf.into_iter().map(|(w, n)| (w.clone(), (1.0 + n.ln()) * self.idf(&w))).collect();
        let norm = v.values().map(|x| x * x).sum::<f64>().sqrt();
        if norm > 0.0 {
            v.values_mut().for_each(|x| *x /= norm);
        }
        v
    }
}

/// Cosine of two normalised vectors, clamped to [0, 1]. 0 when either is empty.
pub fn cosine(a: &Vector, b: &Vector) -> f64 {
    let (small, large) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let dot: f64 = small.iter().filter_map(|(w, x)| large.get(w).map(|y| x * y)).sum();
    if dot.is_finite() {
        dot.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Similarity of each document to `profile`, with IDF fitted on the documents plus the profile.
pub fn similarities(profile: &str, docs: &[&str]) -> Vec<f64> {
    let mut corpus: Vec<&str> = docs.to_vec();
    corpus.push(profile);
    let t = Tfidf::fit(&corpus);
    let p = t.vector(profile);
    docs.iter().map(|d| cosine(&t.vector(d), &p)).collect()
}
