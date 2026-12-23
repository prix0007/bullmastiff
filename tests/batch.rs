//! Batch files: parsing a .txt of job links, and naming builds without collisions.

use resume::batch::{parse_links, unique_name, MAX_BATCH_LINKS};

#[test]
fn splits_on_commas_newlines_semicolons_and_tabs() {
    let p = parse_links("https://a.example/1, https://b.example/2\nhttps://c.example/3;https://d.example/4\thttps://e.example/5");
    assert_eq!(
        p.valid,
        vec![
            "https://a.example/1",
            "https://b.example/2",
            "https://c.example/3",
            "https://d.example/4",
            "https://e.example/5"
        ]
    );
    assert!(p.invalid.is_empty());
    assert_eq!(p.duplicates, 0);
}

#[test]
fn handles_windows_line_endings_and_a_bom() {
    let p = parse_links("\u{feff}https://a.example/1\r\nhttps://b.example/2\r\n");
    assert_eq!(p.valid, vec!["https://a.example/1", "https://b.example/2"]);
    assert!(p.invalid.is_empty(), "{:?}", p.invalid);
}

#[test]
fn strips_quotes_brackets_and_trailing_punctuation() {
    let p = parse_links(r#""https://a.example/1", 'https://b.example/2' <https://c.example/3> (https://d.example/4). https://e.example/5."#);
    assert_eq!(
        p.valid,
        vec![
            "https://a.example/1",
            "https://b.example/2",
            "https://c.example/3",
            "https://d.example/4",
            "https://e.example/5"
        ]
    );
}

#[test]
fn skips_comment_lines_and_blank_lines() {
    let p = parse_links("# my shortlist\n\nhttps://a.example/1\n   # https://skipped.example/x\nhttps://b.example/2\n");
    assert_eq!(p.valid, vec!["https://a.example/1", "https://b.example/2"]);
    assert!(p.invalid.is_empty());
}

#[test]
fn rejects_non_http_and_bare_text_but_reports_it() {
    let p = parse_links("ftp://x.example/a, javascript:alert(1), mailto:me@x.com, example.com/job, not-a-link, https://ok.example/1, http://");
    assert_eq!(p.valid, vec!["https://ok.example/1"]);
    assert_eq!(p.invalid, vec!["ftp://x.example/a", "javascript:alert(1)", "mailto:me@x.com", "example.com/job", "not-a-link", "http://"]);
}

#[test]
fn dedupes_on_the_normalized_url_and_counts_duplicates() {
    let p = parse_links("https://Jobs.Example.com/a, https://jobs.example.com/a,\nHTTPS://jobs.example.com:443/a, https://jobs.example.com/b");
    assert_eq!(p.valid, vec!["https://jobs.example.com/a", "https://jobs.example.com/b"]);
    assert_eq!(p.duplicates, 2);
}

#[test]
fn caps_the_batch_and_reports_the_overflow() {
    let text: String = (0..MAX_BATCH_LINKS + 7).map(|i| format!("https://x.example/{i}\n")).collect();
    let p = parse_links(&text);
    assert_eq!(p.valid.len(), MAX_BATCH_LINKS);
    assert_eq!(p.truncated, 7);
    assert_eq!(p.valid[0], "https://x.example/0");
}

#[test]
fn empty_and_garbage_files_are_safe() {
    for text in ["", "   \n\n\t", ",,,;;;", "\u{0}\u{1}\u{2}", "💥💥💥"] {
        let p = parse_links(text);
        assert!(p.valid.is_empty(), "{text:?}");
    }
}

#[test]
fn unique_name_keeps_same_posting_and_disambiguates_different_ones() {
    // owner(name) -> None: free; Some(None): taken by a pasted-JD build; Some(Some(url)): taken by that posting.
    let taken = |name: &str| -> Option<Option<String>> {
        match name {
            "Nova Labs Engineer" => Some(Some("https://nova.example/jobs/1".into())),
            "Nova Labs Engineer other-board" => Some(Some("https://other-board.example/x".into())),
            "Pasted Co Engineer" => Some(None),
            _ => None,
        }
    };
    // Free name: unchanged.
    assert_eq!(unique_name("Fresh Co Engineer", "https://fresh.example/1", &taken), "Fresh Co Engineer");
    // Same posting again: a rebuild, keep the name.
    assert_eq!(unique_name("Nova Labs Engineer", "https://nova.example/jobs/1", &taken), "Nova Labs Engineer");
    // A pasted-JD record with that name is adopted (same job, now with a source link).
    assert_eq!(unique_name("Pasted Co Engineer", "https://pasted.example/9", &taken), "Pasted Co Engineer");
    // Different posting: site name first...
    assert_eq!(unique_name("Nova Labs Engineer", "https://www.careers.example/2", &taken), "Nova Labs Engineer careers");
    // ...then a counter when the site name is taken too.
    assert_eq!(unique_name("Nova Labs Engineer", "https://other-board.example/y", &taken), "Nova Labs Engineer 2");
}
