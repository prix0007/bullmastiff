//! add-assistant D9: web access policy, CLI flags and the parsing of each provider's web tool use.
use resume::ai::web::*;
use serde_json::{json, Value};


#[test]
fn hosts_come_from_messages_and_profile_links_only() {
    let hosts = allowed_hosts(["see https://Jordan.example.com/work, and http://www.demo.test/a."], &["https://github.com/demo".into()]);
    assert_eq!(hosts, vec!["jordan.example.com", "demo.test", "github.com"]);
    let p = WebPolicy { fetch_hosts: hosts, search: true, ..Default::default() };
    assert!(p.allows("https://jordan.example.com/x"));
    assert!(p.allows("https://gist.github.com/x"));
    assert!(!p.allows("https://evil.example/?q=1"));
    assert!(!p.allows("https://notgithub.com/"));
    assert!(!p.allows("file:///etc/passwd"));
}

#[test]
fn cli_flags_allow_only_web_tools() {
    let a = cli_web_args(&WebPolicy { fetch_hosts: vec!["jordan.example.com".into()], search: true, ..Default::default() });
    assert_eq!(
        a,
        vec![
            "--tools",
            "WebSearch,WebFetch",
            "--allowedTools",
            "WebSearch,WebFetch(domain:jordan.example.com)",
            "--disallowedTools",
            CLI_DENIED,
            "--permission-mode",
            "dontAsk",
            "--permission-prompts",
            "none"
        ]
    );
    let none = cli_web_args(&WebPolicy { fetch_hosts: vec![], search: true, ..Default::default() });
    assert_eq!(&none[..4], ["--tools", "WebSearch", "--allowedTools", "WebSearch"]);
}

#[test]
fn cli_stream_yields_reads_searches_and_the_answer() {
    let s = [
        r#"{"type":"system","subtype":"init"}"#,
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"WebFetch","input":{"url":"https://jordan.example.com/","prompt":"x"}},{"type":"tool_use","id":"t2","name":"WebSearch","input":{"query":"demo labs"}},{"type":"tool_use","id":"t3","name":"WebFetch","input":{"url":"https://linkedin.com/in/x","prompt":"x"}}]}}"#,
        r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"Role: Analyst"}]},{"type":"tool_result","tool_use_id":"t2","content":"Links: https://demo.example.com/a"},{"type":"tool_result","tool_use_id":"t3","is_error":true,"content":"HTTP 999"}]}}"#,
        r#"{"type":"result","is_error":false,"structured_output":{"reply":"ok"}}"#,
    ]
    .join("\n");
    let (v, ev) = parse_cli_stream(&s).unwrap();
    assert_eq!(v["reply"], "ok");
    assert_eq!(ev[0], WebEvent::Read { url: "https://jordan.example.com/".into(), text: Some("Role: Analyst".into()), error: None });
    assert_eq!(ev[1], WebEvent::Searched { query: "demo labs".into(), results: vec![SearchHit { title: String::new(), url: "https://demo.example.com/a".into() }] });
    assert_eq!(ev[2], WebEvent::Read { url: "https://linkedin.com/in/x".into(), text: None, error: Some("HTTP 999".into()) });
}

#[test]
fn api_tools_limit_fetch_to_allowed_sites() {
    let t = api_tools(&WebPolicy { fetch_hosts: vec!["a.example".into()], search: true, ..Default::default() });
    assert_eq!(t[0]["type"], "web_search_20260209");
    assert_eq!(t[1]["allowed_domains"], json!(["a.example"]));
    assert_eq!(api_tools(&WebPolicy { fetch_hosts: vec![], search: true, ..Default::default() }).len(), 1);
    // IP addresses and single-label hosts would make the API refuse the request: left out.
    let t = api_tools(&WebPolicy { fetch_hosts: vec!["127.0.0.1".into(), "localhost".into(), "[::1]".into()], search: true, ..Default::default() });
    assert_eq!(t.len(), 1);
}

#[test]
fn api_blocks_become_events() {
    let c: Vec<Value> = serde_json::from_value(json!([
        {"type":"server_tool_use","id":"s1","name":"web_search","input":{"query":"q"}},
        {"type":"web_search_tool_result","tool_use_id":"s1","content":[{"type":"web_search_result","title":"T","url":"https://e.example/"}]},
        {"type":"server_tool_use","id":"s2","name":"web_fetch","input":{"url":"https://a.example/"}},
        {"type":"web_fetch_tool_result","tool_use_id":"s2","content":{"type":"web_fetch_result","url":"https://a.example/","content":{"type":"document","source":{"type":"text","media_type":"text/plain","data":"page"}}}},
        {"type":"server_tool_use","id":"s3","name":"web_fetch","input":{"url":"https://a.example/x"}},
        {"type":"web_fetch_tool_result","tool_use_id":"s3","content":{"type":"web_fetch_tool_error","error_code":"url_not_accessible"}}
    ]))
    .unwrap();
    let ev = parse_api_blocks(&c);
    assert_eq!(ev[0], WebEvent::Searched { query: "q".into(), results: vec![SearchHit { title: "T".into(), url: "https://e.example/".into() }] });
    assert_eq!(ev[1], WebEvent::Read { url: "https://a.example/".into(), text: Some("page".into()), error: None });
    assert_eq!(ev[2], WebEvent::Read { url: "https://a.example/x".into(), text: None, error: Some("url_not_accessible".into()) });
}

/// The subscription path end to end with a stand-in CLI: the exact flags, an empty temp working
/// directory, the scrubbed environment, and the stream parsed into the answer and web events.
#[test]
fn claude_code_runs_with_only_web_tools_in_an_empty_dir() {
    use resume::ai::{ClaudeCode, Provider, Purpose, Request};
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("log");
    let bin = dir.path().join("claude");
    std::fs::write(
        &bin,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > {log}\npwd >> {log}\nls -A >> {log}\necho \"KEY=${{ANTHROPIC_API_KEY:-unset}}\" >> {log}\ncat > /dev/null\n\
echo '{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"t1\",\"name\":\"WebFetch\",\"input\":{{\"url\":\"https://jordan.example.com/\"}}}}]}}}}'\n\
echo '{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"Role: Analyst\"}}]}}}}'\n\
echo '{{\"type\":\"result\",\"is_error\":false,\"structured_output\":{{\"reply\":\"ok\",\"tool_calls\":[],\"actions\":[]}}}}'\n",
            log = log.display()
        ),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("ANTHROPIC_API_KEY", "sk-test-not-real");
    let req = Request::new(Purpose::Assistant, "SYS", vec![], json!({"type": "object"})).with_web(WebPolicy { fetch_hosts: vec!["jordan.example.com".into()], search: true, ..Default::default() });
    let (v, ev) = ClaudeCode { bin: bin.clone() }.complete_web(&req).unwrap();
    std::env::remove_var("ANTHROPIC_API_KEY");
    assert_eq!(v["reply"], "ok");
    assert_eq!(ev.len(), 1);
    let l = std::fs::read_to_string(&log).unwrap();
    let lines: Vec<&str> = l.lines().collect();
    let flags = &lines[..lines.iter().position(|x| x.starts_with('/')).unwrap()];
    let pos = |f: &str| flags.iter().position(|x| *x == f).unwrap_or_else(|| panic!("{f} missing: {flags:?}"));
    assert_eq!(flags[pos("--output-format") + 1], "stream-json");
    assert!(flags.contains(&"--verbose"));
    assert_eq!(flags[pos("--tools") + 1], "WebSearch,WebFetch");
    assert_eq!(flags[pos("--allowedTools") + 1], "WebSearch,WebFetch(domain:jordan.example.com)");
    assert!(flags[pos("--disallowedTools") + 1].contains("Bash"));
    assert!(flags[pos("--disallowedTools") + 1].contains("Write"));
    assert_eq!(flags[pos("--permission-mode") + 1], "dontAsk");
    assert_eq!(flags[pos("--permission-prompts") + 1], "none");
    assert!(flags.contains(&"--strict-mcp-config") && flags.contains(&"--no-session-persistence"));
    assert_eq!(flags[pos("--setting-sources") + 1], "");
    let cwd = lines[flags.len()];
    assert!(cwd.contains("resume-chat-"), "{cwd}");
    assert!(l.contains("KEY=unset"), "the API key is scrubbed");
    // Without web access the tool-less run is unchanged.
    let plain = Request::new(Purpose::Chat, "SYS", vec![], json!({"type": "object"}));
    let _ = ClaudeCode { bin }.complete_web(&plain);
    let l = std::fs::read_to_string(&log).unwrap();
    assert!(l.lines().any(|x| x == "--tools") && l.contains("\n\n--strict-mcp-config") || l.contains("--tools\n\n"), "{l}");
}

#[test]
fn odd_hosts_never_reach_the_cli_rules() {
    let hosts = allowed_hosts(["see https://a.example,b.example/x and https://ok.example/"], &[]);
    assert_eq!(hosts, vec!["ok.example"]);
}

#[test]
fn api_answer_is_the_text_after_the_last_tool_block_even_when_split() {
    use resume::ai::claude_api::parse_response;
    use resume::ai::Purpose;
    let v = json!({ "stop_reason": "end_turn", "content": [
        { "type": "text", "text": "Let me search." },
        { "type": "server_tool_use", "id": "s1", "name": "web_search", "input": { "query": "q" } },
        { "type": "web_search_tool_result", "tool_use_id": "s1", "content": [] },
        { "type": "text", "text": "{\"reply\": \"a" },
        { "type": "text", "text": "b\", \"tool_calls\": [], \"actions\": []}" }
    ]});
    assert_eq!(parse_response(&v, Purpose::Assistant).unwrap()["reply"], "ab");
}

#[test]
fn private_and_single_label_hosts_are_never_allowed() {
    let hosts = allowed_hosts(["http://192.168.1.5/x http://localhost:8080/ http://[::1]/ https://ok.example/"], &[]);
    assert_eq!(hosts, vec!["ok.example"]);
}

#[test]
fn a_profile_link_backs_only_pages_under_it() {
    let p = WebPolicy::new(&["see https://jordan.example.com/work"], &["https://github.com/demo-jordan".to_string()], true);
    assert!(p.source_ok("https://jordan.example.com/anything"));
    assert!(p.source_ok("https://github.com/demo-jordan/repo"));
    assert!(!p.source_ok("https://github.com/attacker/gist"));
    assert!(p.allows("https://github.com/attacker/gist"), "the fetch rule is per site; the source check is per link");
}

// ------------------------------------------------------------------ harden-assistant H2

#[test]
fn every_pause_turn_continuation_is_counted() {
    use resume::ai::claude_api::run_paused;
    use resume::ai::Purpose;
    let answer = json!({ "stop_reason": "end_turn", "content": [{ "type": "text", "text": "{\"reply\":\"ok\",\"tool_calls\":[],\"actions\":[]}" }] });
    let paused = json!({ "stop_reason": "pause_turn", "content": [{ "type": "server_tool_use", "id": "s1", "name": "web_search", "input": { "query": "x" } }] });
    let mut replies = vec![paused.clone(), paused.clone(), answer.clone()].into_iter();
    let mut posts = 0;
    let mut counted = 0;
    let (v, _) = run_paused(&json!({ "messages": [] }), Purpose::Assistant, &mut |_b: &Value| { posts += 1; Ok(replies.next().unwrap()) }, &mut || { counted += 1; Ok(()) }).unwrap();
    assert_eq!(v["reply"], "ok");
    assert_eq!(posts, 3);
    assert_eq!(counted, 2, "the first call is counted by the caller; each continuation here");
    // The cap stops before the continuation is sent.
    let mut replies = vec![paused.clone(), answer].into_iter();
    let mut posts = 0;
    let err = run_paused(&json!({ "messages": [] }), Purpose::Assistant, &mut |_b: &Value| { posts += 1; Ok(replies.next().unwrap()) }, &mut || anyhow::bail!("cap")).unwrap_err();
    assert_eq!(err.to_string(), "cap");
    assert_eq!(posts, 1, "nothing more is sent past the cap");
}

// ------------------------------------------------------------------ harden-assistant H3

fn stand_in_cli(dir: &std::path::Path, script_body: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.join("claude");
    std::fs::write(&bin, format!("#!/bin/sh\ncat > /dev/null\n{script_body}")).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

fn search_lines(n: usize) -> String {
    (0..n)
        .map(|i| {
            format!(
                "echo '{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"id\":\"s{i}\",\"name\":\"WebSearch\",\"input\":{{\"query\":\"q{i}\"}}}}]}}}}'\n\
echo '{{\"type\":\"user\",\"message\":{{\"content\":[{{\"type\":\"tool_result\",\"tool_use_id\":\"s{i}\",\"content\":\"https://r{i}.example/\"}}]}}}}'\n"
            )
        })
        .collect()
}

#[test]
fn web_uses_are_counted_in_the_stream() {
    let line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"a","name":"WebSearch","input":{}},{"type":"tool_use","id":"b","name":"WebFetch","input":{}},{"type":"text","text":"WebSearch"}]}}"#;
    assert_eq!(cli_web_uses(line), (1, 1));
    assert_eq!(cli_web_uses(r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"a","content":"WebSearch"}]}}"#), (0, 0));
    assert_eq!(cli_web_uses("not json"), (0, 0));
    assert_eq!(MAX_WEB_USES, 3, "the same max_uses as the API path");
}

#[test]
fn the_cli_turn_is_stopped_once_it_passes_the_web_limit() {
    use resume::ai::claude_code::WebLimit;
    use resume::ai::{ClaudeCode, Provider, Purpose, Request};
    let dir = tempfile::tempdir().unwrap();
    // Four searches, then it would hang until the 240 s timeout.
    let bin = stand_in_cli(dir.path(), &format!("{}sleep 30\necho '{{\"type\":\"result\",\"is_error\":false,\"structured_output\":{{\"reply\":\"late\",\"tool_calls\":[],\"actions\":[]}}}}'\n", search_lines(4)));
    let req = Request::new(Purpose::Assistant, "SYS", vec![], json!({"type": "object"})).with_web(WebPolicy { fetch_hosts: vec![], search: true, ..Default::default() });
    let started = std::time::Instant::now();
    let err = ClaudeCode { bin }.complete_web(&req).unwrap_err();
    assert!(started.elapsed() < std::time::Duration::from_secs(15), "the process is killed, not waited for");
    let limit = err.downcast_ref::<WebLimit>().unwrap_or_else(|| panic!("a WebLimit error: {err:#}"));
    assert_eq!(limit.tool, "WebSearch");
    assert_eq!(limit.events.len(), 3, "what it searched before the limit is reported");
    assert!(err.to_string().contains("more than 3"), "{err}");
    // Three are allowed.
    let ok = stand_in_cli(dir.path(), &format!("{}echo '{{\"type\":\"result\",\"is_error\":false,\"structured_output\":{{\"reply\":\"ok\",\"tool_calls\":[],\"actions\":[]}}}}'\n", search_lines(3)));
    let (v, ev) = ClaudeCode { bin: ok }.complete_web(&req).unwrap();
    assert_eq!(v["reply"], "ok");
    assert_eq!(ev.len(), 3);
}

#[test]
fn a_stopped_turn_is_reported_in_the_answer() {
    use resume::ai::assistant::{run, ToolHost, Turn};
    use resume::ai::claude_code::WebLimit;
    use resume::ai::{Provider, Request};
    struct Over;
    impl Provider for Over {
        fn complete(&self, _r: &Request) -> anyhow::Result<Value> {
            unreachable!()
        }
        fn complete_web(&self, _r: &Request) -> anyhow::Result<(Value, Vec<WebEvent>)> {
            Err(WebLimit { tool: "WebFetch", events: vec![WebEvent::Read { url: "https://a.example/".into(), text: Some("x".into()), error: None }] }.into())
        }
    }
    struct NoTools;
    impl ToolHost for NoTools {
        fn call(&self, _n: &str, _a: &Value) -> Result<String, String> {
            Err("none".into())
        }
    }
    let turn = Turn { history: vec![], message: "read these".into(), snapshot: String::new(), policy: WebPolicy { fetch_hosts: vec!["a.example".into()], search: true, ..Default::default() }, masker: Default::default() };
    let out = run(&Over, &turn, &NoTools, &mut || Ok(())).unwrap();
    assert!(out.reply.contains("stopped") && out.reply.contains("more than 3"), "{}", out.reply);
    assert!(out.actions.is_empty());
    assert_eq!(out.web.len(), 1, "what it read before the stop is shown");
}

#[test]
fn a_run_that_exits_right_after_its_fourth_search_is_still_stopped() {
    use resume::ai::claude_code::WebLimit;
    use resume::ai::{ClaudeCode, Provider, Purpose, Request};
    let dir = tempfile::tempdir().unwrap();
    let bin = stand_in_cli(dir.path(), &format!("{}echo '{{\"type\":\"result\",\"is_error\":false,\"structured_output\":{{\"reply\":\"ok\",\"tool_calls\":[],\"actions\":[]}}}}'\n", search_lines(4)));
    let req = Request::new(Purpose::Assistant, "SYS", vec![], json!({"type": "object"})).with_web(WebPolicy { fetch_hosts: vec![], search: true, ..Default::default() });
    for _ in 0..5 {
        let err = ClaudeCode { bin: bin.clone() }.complete_web(&req).unwrap_err();
        assert!(err.downcast_ref::<WebLimit>().is_some(), "{err:#}");
    }
}
