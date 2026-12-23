//! Reply sentiment and pipeline health.

use resume::sentiment::{classify, pipeline_summary, Label, ReplyFact};

#[test]
fn interview_requests_are_detected() {
    for t in [
        "Thanks Jordan! Are you available for a 30 minute call next Tuesday?",
        "We'd love to set up an interview. Please pick a time on my Calendly.",
        "Could you share your availability this week for a quick chat with the team?",
    ] {
        let s = classify(t);
        assert_eq!(s.label, Label::Interview, "{t} -> {s:?}");
        assert!(s.score > 0.5);
        assert!(!s.cues.is_empty());
    }
}

#[test]
fn rejections_are_detected_even_when_polite() {
    for t in [
        "Thank you for your interest. Unfortunately, we have decided to move forward with other candidates.",
        "We appreciate you reaching out, but the position has been filled.",
        "After careful consideration we will not be moving forward with your application.",
    ] {
        let s = classify(t);
        assert_eq!(s.label, Label::Rejection, "{t} -> {s:?}");
        assert!(s.score < -0.5);
    }
}

#[test]
fn auto_replies_positive_and_neutral() {
    assert_eq!(classify("I am out of the office until Monday with limited access to email.").label, Label::AutoReply);
    assert_eq!(classify("Automatic reply: Thanks for your email").label, Label::AutoReply);
    let p = classify("Thanks for reaching out, your background looks great! I'm forwarding this to the hiring manager.");
    assert_eq!(p.label, Label::Positive, "{p:?}");
    assert!(p.score > 0.0);
    let n = classify("Received, thanks.");
    assert_eq!(n.label, Label::Neutral, "{n:?}");
}

#[test]
fn negation_does_not_flip_into_an_interview() {
    let s = classify("We are not able to schedule interviews at this time and have closed the role.");
    assert_ne!(s.label, Label::Interview, "{s:?}");
}

#[test]
fn pipeline_summary_reports_response_rate_labels_and_latency() {
    const H: u64 = 60 * 60 * 1000;
    let facts = vec![
        ReplyFact { app_id: "a".into(), sent_ms: 0, reply_ms: Some(24 * H), label: Some(Label::Interview) },
        ReplyFact { app_id: "b".into(), sent_ms: 0, reply_ms: Some(72 * H), label: Some(Label::Rejection) },
        ReplyFact { app_id: "c".into(), sent_ms: 0, reply_ms: Some(48 * H), label: Some(Label::Positive) },
        ReplyFact { app_id: "d".into(), sent_ms: 0, reply_ms: None, label: None },
    ];
    let s = pipeline_summary(&facts);
    assert_eq!(s.contacted, 4);
    assert_eq!(s.replied, 3);
    assert!((s.response_rate - 0.75).abs() < 1e-9);
    assert_eq!(s.by_label.get("interview"), Some(&1));
    assert_eq!(s.by_label.get("rejection"), Some(&1));
    assert_eq!(s.by_label.get("positive"), Some(&1));
    assert!((s.median_hours_to_reply.unwrap() - 48.0).abs() < 1e-9);
    // Net sentiment: mean of reply scores, in -1..1.
    assert!(s.net_sentiment > -1.0 && s.net_sentiment < 1.0);
    assert_eq!(pipeline_summary(&[]).response_rate, 0.0);
}

#[test]
fn a_single_soft_cue_is_not_a_rejection() {
    for t in [
        "Unfortunately I am traveling this week, but I would love to hear more about your work.",
        "I have to decline the meeting invite for Monday; could we talk Tuesday instead?",
    ] {
        assert_ne!(classify(t).label, Label::Rejection, "{t}");
    }
}
