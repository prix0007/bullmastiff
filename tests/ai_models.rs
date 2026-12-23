//! desktop-ai-provider 5: the model per purpose (D4). Claude Opus 5.5 is the default for every
//! purpose; the user may pick Sonnet 5.5 or Haiku 5.5, and an opt-in background model applies to
//! the four background purposes only. Server-side fallbacks are sent only where the model has them.

use resume::ai::claude_api::build_request;
use resume::ai::models::{self, AiModels, HAIKU, OPUS, SONNET};
use resume::ai::{Purpose, Request};
use resume::assist::ChatMsg;
use serde_json::{json, Value};

fn user(text: &str) -> Vec<ChatMsg> {
    vec![ChatMsg { role: "user".into(), content: text.into() }]
}

fn body(p: Purpose, m: &AiModels) -> Value {
    build_request(&Request::new(p, "SYS", user("hi"), json!({ "type": "object" })).with_model(m.for_purpose(p)))
}

const BACKGROUND: [Purpose; 4] = [Purpose::MailAgent, Purpose::MissionCompany, Purpose::Rerank, Purpose::SummaryFit];

#[test]
fn the_default_for_every_purpose_is_opus_5_5() {
    assert_eq!(OPUS, "claude-opus-5-5");
    let fresh = AiModels::default();
    for p in Purpose::ALL {
        assert_eq!(fresh.for_purpose(p), "claude-opus-5-5", "{p:?}");
        assert_eq!(body(p, &fresh)["model"], "claude-opus-5-5", "{p:?}");
        // A request with no model set (built outside the settings) is Opus too.
        let plain = build_request(&Request::new(p, "SYS", user("hi"), json!({})));
        assert_eq!(plain["model"], "claude-opus-5-5", "{p:?}");
    }
    assert_eq!(Purpose::ALL.len(), 11, "every purpose is listed");
}

#[test]
fn the_background_model_applies_only_to_the_four_background_purposes() {
    let m = AiModels { model: OPUS.into(), background_model: Some(HAIKU.into()) };
    for p in Purpose::ALL {
        let want = if BACKGROUND.contains(&p) { HAIKU } else { OPUS };
        assert_eq!(p.background(), BACKGROUND.contains(&p), "{p:?}");
        assert_eq!(m.for_purpose(p), want, "{p:?}");
        assert_eq!(body(p, &m)["model"], want, "{p:?}");
    }
    // A chosen main model covers every purpose when there is no background model.
    let s = AiModels { model: SONNET.into(), background_model: None };
    assert!(Purpose::ALL.iter().all(|&p| s.for_purpose(p) == SONNET));
}

#[test]
fn fallbacks_follow_the_model() {
    let opus = body(Purpose::Chat, &AiModels::default());
    // Opus 5.5 keeps today's form.
    assert_eq!(opus["fallbacks"], "default");
    let sonnet = body(Purpose::Chat, &AiModels { model: SONNET.into(), background_model: None });
    assert_eq!(sonnet["model"], SONNET);
    assert_eq!(sonnet["fallbacks"], "default");
    // Haiku 5.5 has no server-side fallback: a fallbacks list would be a 400.
    let haiku = body(Purpose::Chat, &AiModels { model: HAIKU.into(), background_model: None });
    assert_eq!(haiku["model"], HAIKU);
    assert!(haiku.get("fallbacks").is_none(), "{haiku}");
    assert_eq!(models::fallbacks(HAIKU), None);
    assert_eq!(models::fallbacks(OPUS), Some(json!("default")));
    assert_eq!(models::fallbacks(SONNET), Some(json!("default")));
}

#[test]
fn no_request_carries_thinking_disabled() {
    for model in models::OFFERED {
        let m = AiModels { model: model.into(), background_model: None };
        for p in Purpose::ALL {
            let b = body(p, &m);
            let thinking = b.get("thinking").cloned().unwrap_or(Value::Null);
            assert_ne!(thinking["type"], "disabled", "{model} {p:?}");
            assert!(b.get("temperature").is_none(), "{model} {p:?}");
        }
    }
}

#[test]
fn the_settings_are_stored_and_validated() {
    let store = resume::store::SharedStore::in_memory().unwrap();
    assert_eq!(models::load(&store).unwrap(), AiModels::default());
    models::save(&store, &AiModels { model: SONNET.into(), background_model: Some(HAIKU.into()) }).unwrap();
    let got = models::load(&store).unwrap();
    assert_eq!(got.model, SONNET);
    assert_eq!(got.background_model.as_deref(), Some(HAIKU));
    // Only the three offered models are accepted.
    let err = models::save(&store, &AiModels { model: "claude-opus-4-1".into(), background_model: None }).unwrap_err();
    assert!(err.to_string().contains("claude-opus-4-1"), "{err}");
    assert!(models::save(&store, &AiModels { model: OPUS.into(), background_model: Some("gpt".into()) }).is_err());
    assert_eq!(models::load(&store).unwrap().model, SONNET, "a refused save changes nothing");
    // A stored value this build does not offer falls back to the default, never to something cheaper.
    store.with(|s| s.settings().set(models::MODEL_KEY, &json!("claude-haiku-4-5"))).unwrap();
    assert_eq!(models::load(&store).unwrap().model, OPUS);
    // "none" means the same model for background work.
    store.with(|s| s.settings().set(models::BACKGROUND_KEY, &json!("none"))).unwrap();
    assert_eq!(models::load(&store).unwrap().background_model, None);
}

#[test]
fn a_request_built_from_the_settings_names_the_chosen_model() {
    let store = resume::store::SharedStore::in_memory().unwrap();
    let req = Request::new(Purpose::Rerank, "SYS", user("hi"), json!({}));
    assert_eq!(models::apply(&store, req.clone()).model.as_deref(), Some(OPUS));
    models::save(&store, &AiModels { model: OPUS.into(), background_model: Some(HAIKU.into()) }).unwrap();
    assert_eq!(models::apply(&store, req.clone()).model.as_deref(), Some(HAIKU));
    let letter = Request::new(Purpose::Generate, "SYS", user("hi"), json!({}));
    assert_eq!(models::apply(&store, letter).model.as_deref(), Some(OPUS));
    // A request that already names a model keeps it.
    assert_eq!(models::apply(&store, req.with_model(SONNET)).model.as_deref(), Some(SONNET));
}
