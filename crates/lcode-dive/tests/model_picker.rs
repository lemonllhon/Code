use lcode_dive::notch_ui::{
    render_island, target_logical_size, IslandMode, IslandMotion, NotchDetail, NotchFrame, NotchHit,
};
use lcode_dive::protocol::{LocaleKind, ModelOption, ModelSelectionRef, ThemeKind};
use lcode_dive::state::MinimalShellState;

fn catalog() -> MinimalShellState {
    let mut state = MinimalShellState::new();
    state.model_options = (0..52)
        .map(|i| ModelOption {
            provider_id: if i < 51 { "first" } else { "last" }.into(),
            provider_name: if i < 51 {
                "甲".repeat(64)
            } else {
                "Beta".into()
            },
            model_id: format!("model-{}", i % 51),
            label: format!("Model {}", i % 51),
            supports_vision_input: i % 5 == 0 || i == 51,
        })
        .collect();
    state.toggle_model_picker();
    state
}

fn frame(state: &MinimalShellState, scale: f32) -> NotchFrame {
    let detail = NotchDetail::Compact;
    let mode = IslandMode::Expanded;
    let (w, h) = target_logical_size(state, mode, detail, false);
    render_island(
        state,
        mode,
        &IslandMotion::new(w, h),
        detail,
        &[0.; 12],
        NotchHit::ModelVisionToggle,
        scale,
        true,
    )
}

fn items(frame: &NotchFrame) -> Vec<usize> {
    frame
        .hits
        .iter()
        .filter_map(|region| match region.hit {
            NotchHit::SelectModelItem(index) => Some(index),
            _ => None,
        })
        .collect()
}

fn assert_hit(frame: &NotchFrame, hit: NotchHit) {
    let rect = frame
        .hits
        .iter()
        .find(|r| r.hit == hit)
        .expect("picker hit")
        .rect;
    assert_eq!(
        frame.hit_test(rect.x + rect.w / 2., rect.y + rect.h / 2.),
        hit
    );
    let input = frame.input_rect.expect("native input rect");
    assert!(rect.y >= input.y + input.h && rect.y + rect.h <= frame.height as f32);
    assert!(rect.x >= 0. && rect.x + rect.w <= frame.width as f32);
}

#[test]
fn filters_page_over_original_rows_and_keep_controls_outside_editor() {
    let mut state = catalog();
    for (locale, theme, scale, badge) in [
        (LocaleKind::ZhCn, ThemeKind::Light, 1., "视觉"),
        (LocaleKind::EnUs, ThemeKind::Dark, 1.75, "Vision"),
    ] {
        state.locale = locale;
        state.theme = theme;
        let full = frame(&state, scale);
        assert_eq!(items(&full), vec![0, 1, 2, 3, 4, 5]);
        assert_eq!(full.texts.iter().filter(|t| t.text == badge).count(), 2);
        let row = full
            .hits
            .iter()
            .find(|h| h.hit == NotchHit::SelectModelItem(0))
            .unwrap()
            .rect;
        let columns: Vec<_> = full
            .texts
            .iter()
            .filter(|t| row.contains(t.rect.x + t.rect.w / 2., t.rect.y + t.rect.h / 2.))
            .collect();
        assert_eq!(columns.len(), 3);
        assert_eq!(columns[1].text, badge);
        assert!(columns
            .windows(2)
            .all(|pair| { pair[0].rect.x + pair[0].rect.w <= pair[1].rect.x }));
        assert!(columns.last().unwrap().rect.x + columns.last().unwrap().rect.w <= row.x + row.w);
        for hit in [
            NotchHit::ModelProviderPrev,
            NotchHit::ModelProviderNext,
            NotchHit::ModelVisionToggle,
            NotchHit::SelectModelDefault,
            NotchHit::ModelPickerScrollDown,
            NotchHit::OpenModelSettings,
        ] {
            assert_hit(&full, hit);
        }
        let mut closed = state.clone();
        closed.toggle_model_picker();
        assert!(full.height - frame(&closed, scale).height <= (276. * scale).ceil() as i32);
    }
    state.toggle_model_vision();
    assert_eq!(items(&frame(&state, 1.)), vec![0, 5, 10, 15, 20, 25]);
    state.scroll_model_picker(100);
    let last = frame(&state, 1.);
    assert_eq!(items(&last), vec![30, 35, 40, 45, 50, 51]);
    assert!(last.texts.iter().any(|t| t.text == "7-12 / 12"));
    assert_hit(&last, NotchHit::ModelPickerScrollUp);
    assert_hit(&last, NotchHit::SelectModelItem(51));
}

#[test]
fn empty_catalog_preserves_default_and_manage_routes() {
    let mut state = MinimalShellState::new();
    state.locale = LocaleKind::EnUs;
    state.toggle_model_picker();
    let empty = frame(&state, 1.25);
    assert!(items(&empty).is_empty());
    assert!(empty
        .texts
        .iter()
        .any(|t| t.text.contains("No available models")));
    assert_hit(&empty, NotchHit::SelectModelDefault);
    assert_hit(&empty, NotchHit::OpenModelSettings);
    assert!(!empty.hits.iter().any(|r| matches!(
        r.hit,
        NotchHit::ModelProviderPrev | NotchHit::ModelProviderNext | NotchHit::ModelVisionToggle
    )));
}

#[test]
fn switching_provider_preserves_duplicate_model_identity_and_recovers_empty_filter() {
    let mut state = catalog();
    state.selected_model = Some(ModelSelectionRef {
        provider_id: "first".into(),
        model_id: "model-0".into(),
    });
    state.cycle_model_provider(-1);
    let last = frame(&state, 1.);
    assert_eq!(items(&last), vec![51]);
    assert!(last.texts.iter().any(|r| r.text == "Beta"));
    assert!(last.texts.iter().any(|r| r.text == "Model 0" && !r.bold));
    assert_hit(&last, NotchHit::SelectModelItem(51));
    state.model_options[51].supports_vision_input = false;
    state.toggle_model_vision();
    let empty = frame(&state, 1.);
    assert!(items(&empty).is_empty());
    assert!(empty.texts.iter().any(|t| t.text.contains("没有视觉模型")));
    assert_hit(&empty, NotchHit::ModelVisionToggle);
    assert_hit(&empty, NotchHit::ModelProviderNext);
    assert_hit(&empty, NotchHit::OpenModelSettings);
    state.toggle_model_vision();
    assert_eq!(items(&frame(&state, 1.)), vec![51]);
    state.cycle_model_provider(1);
    assert_eq!(items(&frame(&state, 1.)), vec![0, 1, 2, 3, 4, 5]);
}
