//! ai::Provider: one trait for model calls by purpose, with the fact guard applied centrally to
//! every purpose that produces user-facing text.

use resume::ai::{self, LineGuard, Provider, Purpose, Request};
use resume::assist::ChatMsg;
use resume::compose::EmailFacts;
use resume::keywords::Lexicon;
use resume::tailor::DocLine;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;

/// Returns a canned answer (or error) and records every request it is given.
struct Canned {
    answer: Result<Value, String>,
    seen: Mutex<Vec<Request>>,
}

impl Canned {
    fn ok(v: Value) -> Self {
        Canned { answer: Ok(v), seen: Mutex::new(vec![]) }
    }
    fn err(e: &str) -> Self {
        Canned { answer: Err(e.into()), seen: Mutex::new(vec![]) }
    }
    fn last(&self) -> Request {
        self.seen.lock().unwrap().last().cloned().expect("the provider was called")
    }
}

impl Provider for Canned {
    fn complete(&self, req: &Request) -> anyhow::Result<Value> {
        self.seen.lock().unwrap().push(req.clone());
        self.answer.clone().map_err(|e| anyhow::anyhow!(e))
    }
}

fn lex() -> Lexicon {
    let f = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let p = resume::profile::Profile::load(&f.join("profile.toml")).unwrap();
    Lexicon::load(&f.join("lexicon.txt"), &p.all_skill_items()).unwrap()
}

fn doc() -> Vec<DocLine> {
    vec![
        DocLine { id: "summary/0".into(), section: "Summary".into(), text: "Frontend engineer with 5 years in React.".into(), raw: "Frontend engineer with 5 years in React.".into(), overridden: false },
        DocLine { id: "exp/0/b/1".into(), section: "Senior Data Analyst · Northwind Analytics".into(), text: "Migrated Ledgerline to SSR on React 19".into(), raw: "Migrated Ledgerline to **SSR** on React 19".into(), overridden: false },
    ]
}

const PROFILE: &str = "Frontend engineer with 5 years in React. Migrated Ledgerline to SSR on React 19. Led 12 engineers. TypeScript.";

fn user(text: &str) -> Vec<ChatMsg> {
    vec![ChatMsg { role: "user".into(), content: text.into() }]
}

/// The profile an email polish is also checked against (skills and names).
fn pg(lx: &Lexicon) -> ai::ProfileGuard<'_> {
    ai::ProfileGuard { profile_text: PROFILE, lex: lx }
}

fn facts() -> EmailFacts {
    EmailFacts { sender_name: "Jordan".into(), contact_name: "Jane Doe".into(), role: "Frontend Engineer".into(), company: Some("Acme".into()), ..Default::default() }
}

#[test]
fn purposes_say_whether_they_produce_user_facing_text() {
    assert!(Purpose::Chat.user_facing());
    assert!(Purpose::Polish.user_facing());
    assert!(Purpose::Generate.user_facing());
    // Rerank reasons are shown in Jobs ("Reranked by Claude"), so they are fact-guarded too.
    assert!(Purpose::Rerank.user_facing());
}

#[test]
fn chat_goes_through_the_provider_and_its_proposals_are_guarded_centrally() {
    let p = Canned::ok(json!({
        "reply": "Two options.",
        "proposals": [
            { "id": "exp/0/b/1", "new_text": "Migrated Ledgerline to SSR on React 19, leading 12 engineers", "reason": "borrowed" },
            { "id": "exp/0/b/1", "new_text": "Led Ledgerline's migration to **SSR** on React 19", "reason": "honest" }
        ]
    }));
    let d = doc();
    let lx = lex();
    let out = ai::chat(&p, "SYSTEM", &user("make it punchier"), &LineGuard { doc: &d, profile_text: PROFILE, lex: &lx }).unwrap();
    assert_eq!(out.reply, "Two options.");
    assert_eq!(out.proposals.len(), 2);
    assert!(!out.proposals[0].allowed && out.proposals[0].problem.as_deref().unwrap().contains("12"), "{:?}", out.proposals[0]);
    assert!(out.proposals[1].allowed, "{:?}", out.proposals[1]);
    let req = p.last();
    assert_eq!(req.purpose, Purpose::Chat);
    assert_eq!(req.system, "SYSTEM");
    assert_eq!(req.messages[0].content, "make it punchier");
    assert_eq!(req.schema, resume::assist::reply_schema());
}

#[test]
fn chat_replies_that_mention_facts_not_in_the_profile_are_kept_but_marked_unverified() {
    let d = doc();
    let lx = lex();
    let g = LineGuard { doc: &d, profile_text: PROFILE, lex: &lx };
    let reply = |r: &str| ai::chat(&Canned::ok(json!({ "reply": r, "proposals": [] })), "S", &user("hi"), &g).unwrap();
    for bad in [
        "As a Kubernetes expert you will shine here.",
        "Mention that you led 40 engineers.",
        "Add that you worked with Globex.",
        "Lead with **Kube\u{200B}rnetes** in the summary.",
        "Say you led two teams.",
        "Here are 3 options: say you led 3 teams.",
    ] {
        let out = reply(bad);
        assert_eq!(out.reply, bad, "the reply is kept");
        assert!(out.reply_unverified.is_some(), "{bad}");
    }
    assert!(reply("As a Kubernetes expert you will shine here.").reply_unverified.unwrap().contains("Kubernetes"));
    for ok in [
        "Two options.",
        "Your Ledgerline bullet is strong: SSR on React 19 and TypeScript fit this job.",
        "Here is a sharper version of exp/0/b/1.",
        "You led 12 engineers; say so in the summary.",
        "Here are 3 options and two quick tweaks.",
    ] {
        assert_eq!(reply(ok).reply_unverified, None, "{ok}");
    }
}

#[test]
fn chat_errors_and_malformed_answers_surface() {
    let d = doc();
    let lx = lex();
    let g = LineGuard { doc: &d, profile_text: PROFILE, lex: &lx };
    let e = ai::chat(&Canned::err("Claude API error 529: overloaded"), "S", &user("hi"), &g).unwrap_err();
    assert!(e.to_string().contains("overloaded"), "{e}");
    assert!(ai::chat(&Canned::ok(json!({ "nope": 1 })), "S", &user("hi"), &g).is_err());
}

#[test]
fn polish_goes_through_the_provider_and_is_guarded_against_the_draft_it_was_given() {
    let lx = lex();
    let subject = "Frontend Engineer at Acme";
    let body = "Hi Jane,\nI cut refresh time by 64%.\nThanks,\nJordan";
    let ok = Canned::ok(json!({ "subject": "Frontend role at Acme", "body": "Hi Jane,\nI reduced refresh time by 64%.\nBest,\nJordan" }));
    let (s, b) = ai::polish(&ok, subject, body, &facts(), &pg(&lx)).unwrap();
    assert_eq!(s, "Frontend role at Acme");
    assert!(b.contains("64%"));
    let req = ok.last();
    assert_eq!(req.purpose, Purpose::Polish);
    assert!(req.messages[0].content.contains("I cut refresh time by 64%."), "the draft is the source it was given");
    assert_eq!(req.schema["required"], json!(["subject", "body"]));

    let invented = Canned::ok(json!({ "subject": subject, "body": "Hi Jane, with 12 years of experience I cut refresh time by 64%." }));
    let e = ai::polish(&invented, subject, body, &facts(), &pg(&lx)).unwrap_err().to_string();
    assert!(e.contains("12") && e.contains("kept the original"), "{e}");
    let word = Canned::ok(json!({ "subject": subject, "body": "Hi Jane, I cut refresh time by 64% for a dozen teams." }));
    assert!(ai::polish(&word, subject, body, &facts(), &pg(&lx)).is_err());
    assert!(ai::polish(&Canned::err("no key"), subject, body, &facts(), &pg(&lx)).is_err());
    assert!(ai::polish(&Canned::ok(json!({ "subject": subject })), subject, body, &facts(), &pg(&lx)).is_err(), "missing body");
}

#[test]
fn polish_is_blocked_when_it_adds_skills_or_names_not_in_the_draft_or_profile() {
    let lx = lex();
    let subject = "Frontend Engineer at Acme";
    let body = "Hi Jane,\nI build React apps.\nThanks,\nJordan";
    for bad in [
        "Hi Jane,\nAs a Kubernetes and Rust expert I built React dashboards.\nThanks,\nJordan",
        "Hi Jane,\nI build React apps for Globex.\nThanks,\nJordan",
        // Markup and zero-width characters can't hide a skill.
        "Hi Jane,\nI build React apps on **Kubernetes**.\nThanks,\nJordan",
        "Hi Jane,\nI build React apps on Kube\u{200B}rnetes.\nThanks,\nJordan",
    ] {
        let p = Canned::ok(json!({ "subject": subject, "body": bad }));
        let e = ai::polish(&p, subject, body, &facts(), &pg(&lx)).expect_err(bad).to_string();
        assert!(e.contains("kept the original") && (e.contains("skills") || e.contains("names")), "{bad}: {e}");
    }
    let bad_subject = Canned::ok(json!({ "subject": "Kubernetes engineer for Acme", "body": body }));
    assert!(ai::polish(&bad_subject, subject, body, &facts(), &pg(&lx)).is_err(), "the subject is guarded too");
    // Skills and names from the profile, the draft and the facts it was given are fine.
    for ok in [
        "Hi Jane,\nI build React and TypeScript apps, most recently Ledgerline.\nBest,\nJordan",
        "Hi Jane,\nI build React apps and would love to talk about the Frontend Engineer role at Acme.\nThanks,\nJordan",
    ] {
        let p = Canned::ok(json!({ "subject": subject, "body": ok }));
        assert!(ai::polish(&p, subject, body, &facts(), &pg(&lx)).is_ok(), "{ok}");
    }
}

#[test]
fn generated_text_is_guarded_against_its_source() {
    let source = "Migrated Ledgerline to SSR on React 19. Cut refresh time by 64%.";
    let ok = Canned::ok(json!({ "text": "I migrated Ledgerline to SSR on React 19 and cut refresh time by 64%." }));
    assert!(ai::generate(&ok, "SYSTEM", "Write a cover letter", source).unwrap().contains("64%"));
    let req = ok.last();
    assert_eq!(req.purpose, Purpose::Generate);
    assert_eq!(req.messages[0].content, "Write a cover letter");
    assert_eq!(req.schema["required"], json!(["text"]));

    for bad in [
        "I migrated Ledgerline for 40 teams.",
        "I migrated Ledgerline, see https://evil.example/x.",
        "I migrated Ledgerline for a dozen teams.",
        // Markup removal would hide these targets; the PDF would still link to them.
        "I built [Ledgerline](https://evil.example/x).",
        "I built [Ledgerline](//evil.example).",
        "I built Ledgerline \\href{https://evil.example}{here}.",
        "I built [Ledgerline](https://>@evil\u{FE0F}.example).",
        "I migrated Ledgerline, see https:/\u{1}/evil\u{1}.example.",
    ] {
        let p = Canned::ok(json!({ "text": bad }));
        assert!(ai::generate(&p, "S", "go", source).is_err(), "{bad}");
    }
    assert!(ai::generate(&Canned::ok(json!({ "text": "   " })), "S", "go", source).is_err(), "empty text");
}

#[test]
fn rerank_returns_guarded_structured_output() {
    let cands = vec![
        ai::RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme. React.".into() },
        ai::RerankCandidate { id: "b".into(), text: "Frontend Engineer at Globex. React and TypeScript.".into() },
    ];
    let p = Canned::ok(json!({ "items": [{ "id": "b", "fit": "strong", "reason": "React and TypeScript" }, { "id": "a", "fit": "fair", "reason": "React" }] }));
    let picks = ai::rerank(&p, &cands, PROFILE, &lex()).unwrap();
    assert_eq!(picks.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
    assert_eq!(picks[0].fit, resume::matching::rerank::Fit::Strong);
    let req = p.last();
    assert_eq!(req.purpose, Purpose::Rerank);
    assert_eq!(req.schema, ai::rerank_schema());
    // An invented skill in a reason is rejected centrally, like any user-facing text.
    let bad = Canned::ok(json!({ "items": [{ "id": "b", "fit": "good", "reason": "Kubernetes match" }, { "id": "a", "fit": "good", "reason": "React" }] }));
    let e = ai::rerank(&bad, &cands, PROFILE, &lex()).unwrap_err();
    assert!(e.is_invalid_answer() && e.to_string().contains("Kubernetes"), "{e}");
}

#[test]
fn claude_api_request_follows_the_purpose() {
    let chat = ai::claude_api::build_request(&Request::new(Purpose::Chat, "SYS", user("hi"), resume::assist::reply_schema()));
    assert_eq!(chat["model"], "claude-opus-5-5");
    assert_eq!(chat["output_config"]["effort"], "medium");
    assert_eq!(chat["output_config"]["format"]["schema"]["required"], json!(["reply", "proposals"]));
    assert_eq!(chat["fallbacks"], "default");
    assert_eq!(chat["system"], "SYS");
    assert_eq!(chat["messages"][0]["content"], "hi");
    let polish = ai::claude_api::build_request(&Request::new(Purpose::Polish, "SYS", user("draft"), json!({})));
    assert_eq!(polish["output_config"]["effort"], "low");
    // The purpose-specific builders are this generic request.
    assert_eq!(resume::assist::build_chat_request("SYS", &user("hi")), chat);

    let text = |t: &str| json!({ "stop_reason": "end_turn", "content": [{ "type": "text", "text": t }] });
    assert_eq!(ai::claude_api::parse_response(&text("{\"text\":\"x\"}"), Purpose::Generate).unwrap()["text"], "x");
    let refused = json!({ "stop_reason": "refusal", "content": [] });
    assert!(ai::claude_api::parse_response(&refused, Purpose::Chat).unwrap_err().to_string().contains("declined"));
    assert!(ai::claude_api::parse_response(&refused, Purpose::Polish).unwrap_err().to_string().contains("kept the original"));
    let cut = json!({ "stop_reason": "max_tokens", "content": [] });
    assert!(ai::claude_api::parse_response(&cut, Purpose::Chat).unwrap_err().to_string().contains("cut off"));
    assert!(ai::claude_api::parse_response(&text("not json"), Purpose::Chat).is_err());
}

#[test]
fn claude_code_runs_with_the_purposes_schema() {
    let schema = json!({ "type": "object", "required": ["subject", "body"] });
    let a = ai::claude_code::args("SYS", &schema);
    let at = a.iter().position(|x| x == "--json-schema").unwrap();
    assert_eq!(serde_json::from_str::<Value>(&a[at + 1]).unwrap(), schema);
    assert!(a.windows(2).any(|w| w[0] == "--tools" && w[1].is_empty()));
    let v = ai::claude_code::parse_output(r#"{"is_error":false,"structured_output":{"subject":"s","body":"b"}}"#).unwrap();
    assert_eq!(v["body"], "b");
    assert!(ai::claude_code::parse_output(r#"{"is_error":true,"result":"Not logged in"}"#).unwrap_err().to_string().contains("Not logged in"));
}

#[test]
fn claude_code_runs_on_the_model_the_settings_chose() {
    let schema = json!({ "type": "object" });
    let req = ai::Request::new(Purpose::MailAgent, "SYS", vec![], schema.clone()).with_model("claude-haiku-5-5");
    let a = ai::claude_code::request_args(&req);
    assert!(a.windows(2).any(|w| w[0] == "--model" && w[1] == "claude-haiku-5-5"), "{a:?}");
    let plain = ai::Request::new(Purpose::MailAgent, "SYS", vec![], schema);
    assert!(!ai::claude_code::request_args(&plain).iter().any(|x| x == "--model"), "no model: Claude Code's own default");
}

#[test]
fn the_fake_provider_answers_every_purpose_deterministically() {
    let d = doc();
    let lx = lex();
    let system = resume::assist::build_system(&d, PROFILE, "jd", "Acme");
    let g = LineGuard { doc: &d, profile_text: PROFILE, lex: &lx };
    let out = ai::chat(&ai::Fake, &system, &user("make the second line punchier"), &g).unwrap();
    assert_eq!(out.proposals.len(), 1);
    assert_eq!(out.proposals[0].id, "exp/0/b/1");
    assert!(out.proposals[0].new_text.ends_with("(sharpened)") && out.proposals[0].allowed);
    let k = ai::chat(&ai::Fake, &system, &user("add kubernetes"), &g).unwrap();
    assert!(!k.proposals[0].allowed, "the guard still applies to the fake");
    let q = ai::chat(&ai::Fake, &system, &user("why this order?"), &g).unwrap();
    assert!(q.proposals.is_empty() && !q.reply.is_empty());

    let (s, b) = ai::polish(&ai::Fake, "Subject line", "Hi Jane,\nBody 64%.", &facts(), &pg(&lx)).unwrap();
    assert_eq!((s.as_str(), b.as_str()), ("Subject line", "Hi Jane,\nBody 64%."));
    assert!(ai::generate(&ai::Fake, "S", "Ledgerline on React 19", "Ledgerline on React 19").is_ok());
    let cands = vec![ai::RerankCandidate { id: "a".into(), text: "Frontend Engineer at Acme".into() }, ai::RerankCandidate { id: "b".into(), text: "React Engineer at Globex".into() }];
    // The Fake grades (no skill list in this summary): descending in the given order.
    let js = ai::rerank(&ai::Fake, &cands, "Skills: React", &lx).unwrap();
    use resume::matching::rerank::Fit;
    assert_eq!(js.iter().map(|x| (x.id.as_str(), x.fit)).collect::<Vec<_>>(), [("a", Fit::Good), ("b", Fit::Strong)], "the first skill-titled listing is strong");
    let js = ai::rerank(&ai::Fake, &cands, PROFILE, &lx).unwrap();
    assert_eq!(js.iter().map(|x| (x.id.as_str(), x.fit)).collect::<Vec<_>>(), [("a", Fit::Good), ("b", Fit::Fair)], "no skill list: descending");
}
