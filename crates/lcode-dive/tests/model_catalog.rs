use lcode_dive::protocol::{parse_host_to_assistant_line, BindingSummary, ModeCapabilities};
use lcode_dive::state::MinimalShellState;
use serde_json::{json, Value};

fn fixture() -> MinimalShellState {
    let mut state = MinimalShellState::new();
    state.handshake_accepted = true;
    state.binding_active = true;
    state.binding = Some(BindingSummary {
        binding_id: "b".into(),
        binding_generation: 1,
        mode_capabilities: ModeCapabilities {
            ask: true,
            look: true,
            act: true,
        },
    });
    state
}

fn send(s: &mut MinimalShellState, mut frame: Value) {
    frame["bindingId"] = json!("b");
    frame["bindingGeneration"] = frame.get("bindingGeneration").cloned().unwrap_or(json!(1));
    s.handle_host_message(parse_host_to_assistant_line(&frame.to_string()).unwrap())
        .unwrap();
}

fn option(i: usize) -> Value {
    let mut item = json!({"providerId":format!("provider-{}", i/50), "providerName":"Duplicate", "modelId":format!("m{}",i%50), "label":"same"});
    if i.is_multiple_of(3) {
        item["supportsVisionInput"] = json!(true);
    }
    item
}

fn config(revision: u64) -> Value {
    json!({"type":"host.configSummary","configRevision":revision,"theme":"dark","locale":"zh-CN",
        "voiceSummary":{"enabled":true,"available":true,"fallbackCount":0},
        "computerUseSummary":{"enabled":true,"helperCompatible":true,"permissionsReady":true},
        "modeCapabilities":{"ask":true,"look":true,"act":true}})
}

fn page(revision: u64, start: usize, end: usize, last: bool) -> Value {
    json!({"type":"host.modelCatalogPage","configRevision":revision,"offset":start,"last":last,
        "modelOptions": (start..end).map(option).collect::<Vec<_>>()})
}

#[test]
fn no_partial_catalog_or_stale_pages_and_filters_keep_original_indices() {
    let mut s = fixture();
    let mut initial = config(0);
    initial["modelOptions"] = json!([option(9)]);
    send(&mut s, initial.clone());
    send(&mut s, config(1));
    send(&mut s, page(1, 0, 48, false));
    assert_eq!(s.model_options.len(), 1);
    send(&mut s, config(2));
    send(&mut s, page(1, 48, 60, true));
    let mut wrong = page(2, 0, 5, true);
    wrong["bindingGeneration"] = json!(2);
    send(&mut s, wrong);
    assert_eq!(s.model_options.len(), 1);
    send(&mut s, page(2, 0, 48, false));
    send(&mut s, page(2, 48, 60, true));
    send(&mut s, page(2, 0, 1, true));
    send(&mut s, initial);
    assert_eq!(s.model_options.len(), 60);
    s.toggle_model_picker();
    s.cycle_model_provider(-1);
    assert_eq!(s.model_provider_filter.as_deref(), Some("provider-1"));
    s.scroll_model_picker(50);
    assert_eq!(s.model_picker_scroll, 4);
    s.toggle_model_vision();
    assert_eq!(s.model_picker_scroll, 0);
    assert_eq!(
        s.filtered_model_indices().collect::<Vec<_>>(),
        vec![51, 54, 57]
    );
    s.cycle_model_provider(1);
    assert_eq!(s.model_provider_filter, None);
    assert_eq!(s.filtered_model_indices().count(), 20);
    s.cycle_model_provider(-1);
    let mut smaller = config(3);
    smaller["modelOptions"] = json!([option(1)]);
    send(&mut s, smaller);
    assert_eq!(s.model_provider_filter, None);
    assert_eq!(s.filtered_model_indices().count(), 0);
    send(
        &mut s,
        json!({"type":"host.bindingUpdated","bindingGeneration":2,"state":"invalidated",
        "modeCapabilities":{"ask":false,"look":false,"act":false}}),
    );
    assert!(s.model_options.is_empty());
    assert!(!s.model_picker_open && !s.model_vision_only);
}

#[test]
fn rejects_malformed_or_discontinuous_catalogs() {
    let mut s = fixture();
    send(&mut s, config(1));
    send(&mut s, page(1, 0, 5, false));
    send(&mut s, page(1, 6, 8, true));
    assert!(s.model_options.is_empty());
    for mut p in [
        page(1, 0, 0, false),
        page(1, 0, 49, true),
        page(1, 65535, 65537, true),
        {
            let mut malformed = page(1, 0, 1, true);
            malformed["modelOptions"][0]["supportsVisionInput"] = json!("true");
            malformed
        },
    ] {
        p["bindingId"] = json!("b");
        p["bindingGeneration"] = json!(1);
        assert!(parse_host_to_assistant_line(&p.to_string()).is_err());
    }
}

#[test]
fn rejected_pick_restores_actual_model_without_rolling_back_newer_settings() {
    let mut s = fixture();
    let mut initial = config(1);
    initial["modelDisplayName"] = json!("Active");
    initial["selectedModel"] = json!({"providerId":"p","modelId":"old"});
    send(&mut s, initial);
    let rejected = json!({"type":"host.controlAck", "requestId":"pick", "controlKind":"selectModel","status":"rejected","reasonCode":"model_not_found"});
    s.queue_select_model("pick", None).unwrap();
    assert!(s.selected_model.is_none());
    send(&mut s, rejected.clone());
    assert_eq!(s.model_display_name.as_deref(), Some("Active"));
    assert_eq!(s.selected_model.as_ref().unwrap().model_id, "old");
    assert!(s.last_status_notice.is_some());
    s.queue_select_model("other", None).unwrap();
    let mut newer = config(2);
    newer["modelDisplayName"] = json!("Fresh");
    send(&mut s, newer);
    let mut delayed = rejected;
    delayed["requestId"] = json!("other");
    send(&mut s, delayed);
    assert_eq!(s.model_display_name.as_deref(), Some("Fresh"));
}
