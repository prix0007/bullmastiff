//! A new data folder has no profile or lexicon. The first run seeds them from the files embedded in
//! the binary (a blank profile for the first-run wizard, the default skills lexicon; design D2, D5),
//! never from the source tree, and never overwrites files the user already has.

use resume::engine::seed_missing;
use std::fs;
use std::path::{Path, PathBuf};

fn tmp(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("seed-{tag}-{}-{}", std::process::id(), resume::tracker::now_ms()));
    fs::create_dir_all(&d).unwrap();
    d
}

/// A folder with no resources/ beside it: seeding uses the embedded copies only.
fn root_with_resources(tag: &str) -> PathBuf {
    tmp(tag)
}

#[test]
fn a_fresh_clone_gets_a_blank_profile_and_the_default_lexicon() {
    let root = root_with_resources("fresh");
    let (profile, lexicon) = (root.join("data/profile.toml"), root.join("data/lexicon.txt"));
    let seeded = seed_missing(&root.join("data"), &profile, &lexicon).unwrap();
    assert_eq!(seeded, vec![profile.clone(), lexicon.clone()]);
    let p = resume::profile::Profile::load(&profile).expect("the seeded profile loads");
    assert!(p.experience.is_empty(), "the seeded profile is blank");
    assert_eq!(fs::read_to_string(&profile).unwrap(), include_str!("../resources/blank-profile.toml"));
    assert!(fs::read_to_string(&lexicon).unwrap().lines().count() > 50, "the default lexicon is not empty");
}

#[test]
fn existing_files_are_never_overwritten() {
    let root = root_with_resources("keep");
    fs::create_dir_all(root.join("data")).unwrap();
    let (profile, lexicon) = (root.join("data/profile.toml"), root.join("data/lexicon.txt"));
    fs::write(&profile, "# mine\n").unwrap();
    fs::write(&lexicon, "mine\n").unwrap();
    assert!(seed_missing(&root.join("data"), &profile, &lexicon).unwrap().is_empty());
    assert_eq!(fs::read_to_string(&profile).unwrap(), "# mine\n");
    assert_eq!(fs::read_to_string(&lexicon).unwrap(), "mine\n");
}

#[test]
fn only_one_missing_file_is_seeded() {
    let root = root_with_resources("one");
    fs::create_dir_all(root.join("data")).unwrap();
    let (profile, lexicon) = (root.join("data/profile.toml"), root.join("data/lexicon.txt"));
    fs::write(&profile, "# mine\n").unwrap();
    assert_eq!(seed_missing(&root.join("data"), &profile, &lexicon).unwrap(), vec![lexicon.clone()]);
    assert_eq!(fs::read_to_string(&profile).unwrap(), "# mine\n");
}

#[test]
fn a_custom_path_outside_data_is_not_seeded() {
    // `--profile some/other.toml` that does not exist stays an error for the caller, not a blank file.
    let root = root_with_resources("custom");
    let (profile, lexicon) = (root.join("elsewhere/profile.toml"), root.join("elsewhere/lexicon.txt"));
    assert!(seed_missing(&root.join("data"), &profile, &lexicon).unwrap().is_empty());
    assert!(!profile.exists() && !lexicon.exists());
}

#[test]
fn data_is_ignored_by_git_and_the_defaults_ship_in_resources() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let gi = fs::read_to_string(root.join(".gitignore")).unwrap();
    assert!(gi.lines().any(|l| l.trim() == "/data/"), ".gitignore ignores /data/");
    assert!(root.join("resources/blank-profile.toml").is_file());
    assert!(root.join("resources/lexicon.txt").is_file());
}
