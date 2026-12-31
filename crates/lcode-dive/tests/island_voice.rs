use lcode_dive::notch_ui::{
    render_island, target_logical_size, IslandMode, IslandMotion, NotchDetail, NotchFrame, NotchHit,
};
use lcode_dive::protocol::{
    BindingSummary, CuaTurnSummary, LocaleKind, ModeCapabilities, PendingApprovalSummary,
    ProgressPhase, ThemeKind,
};
use lcode_dive::state::MinimalShellState;

fn frame(state: &MinimalShellState, mode: IslandMode, scale: f32, hovered: bool) -> NotchFrame {
    let detail = NotchDetail::Compact;
    let (w, h) = target_logical_size(state, mode, detail, hovered);
    let mut motion = IslandMotion::new(w, h);
    motion.hover.value = if hovered { 1.0 } else { 0.0 };
    render_island(
        state,
        mode,
        &motion,
        detail,
        &[
            0.15, 0.4, 0.7, 0.22, 0.62, 0.94, 0.8, 0.55, 0.37, 0.76, 0.44, 0.18,
        ],
        NotchHit::None,
        scale,
        false,
    )
}

fn has(frame: &NotchFrame, hit: NotchHit) -> bool {
    frame.hits.iter().any(|region| {
        let rect = region.rect;
        region.hit == hit && frame.hit_test(rect.x + rect.w / 2.0, rect.y + rect.h / 2.0) == hit
    })
}

fn speaking() -> MinimalShellState {
    let mut state = MinimalShellState::new();
    state.locale = LocaleKind::ZhCn;
    state.handshake_accepted = true;
    state.binding_active = true;
    state.binding = Some(BindingSummary {
        binding_id: "test".into(),
        binding_generation: 1,
        mode_capabilities: ModeCapabilities {
            ask: true,
            look: true,
            act: true,
        },
    });
    state.continuous_listening = true;
    state.queue_dictation_start("mic", "local").unwrap();
    state.active_dictation.as_mut().unwrap().interim_preview = "帮我整理下载目录".into();
    state
}

#[test]
fn idle_orb_opens_the_editor_and_hover_exposes_an_explicit_voice_button() {
    let state = MinimalShellState::new();
    for scale in [1.0, 1.25, 1.5, 2.5] {
        for hovered in [true, false] {
            let idle = frame(&state, IslandMode::Idle, scale, hovered);
            if !hovered {
                assert_eq!(idle.height, idle.width);
            }
            assert_eq!(
                idle.hit_test(idle.width as f32 / 2.0, idle.height as f32 / 2.0),
                NotchHit::IslandBody
            );
            assert_eq!(has(&idle, NotchHit::Mic), hovered);
            if hovered {
                let left = idle.shadow_pad_px as f32 + 24. * scale;
                let y = idle.height as f32 / 2.;
                assert_eq!(idle.hit_test(left, y), NotchHit::Mic);
                assert_eq!(
                    idle.hit_test(idle.width as f32 - left, y),
                    NotchHit::ToggleExpand
                );
            }
            assert_eq!(idle.hit_test(0., 0.), NotchHit::None);
            assert_eq!(idle.input_rect, None);
        }
    }
}

#[test]
fn floating_hover_keeps_the_initial_orb_position_clickable_during_animation() {
    let state = MinimalShellState::new();
    for width in [52., 99., 130., 151., 168.] {
        let idle = render_island(
            &state,
            IslandMode::Idle,
            &IslandMotion::new(width, 48.),
            NotchDetail::Compact,
            &[0.; 12],
            NotchHit::None,
            1.,
            false,
        );
        assert_eq!(
            idle.hit_test(idle.width as f32 / 2., idle.height as f32 / 2.),
            NotchHit::IslandBody,
            "width={width}"
        );
    }
}

#[test]
fn compact_body_and_title_drag_regions_do_not_cover_action_buttons() {
    let mut state = speaking();
    state.phase = ProgressPhase::Running;
    state.active_foreground_execution_id = Some("execution".into());
    for scale in [1., 1.5, 2.5] {
        let capsule = frame(&state, IslandMode::Compact, scale, true);
        assert_eq!(
            capsule.hit_test(capsule.width as f32 / 2., capsule.height as f32 / 2.),
            NotchHit::IslandBody
        );
        assert!(has(&capsule, NotchHit::Stop));
        assert!(has(&capsule, NotchHit::Mic));
        let panel = frame(&state, IslandMode::Expanded, scale, true);
        assert!(has(&panel, NotchHit::DragBar));
        assert!(has(&panel, NotchHit::ToggleExpand));
        assert!(has(&panel, NotchHit::OpenSession));
    }
}

#[test]
fn active_command_has_independent_mic_and_stop_actions_and_shows_interruption() {
    let mut state = speaking();
    state.phase = ProgressPhase::Running;
    state.active_foreground_execution_id = Some("execution".into());
    for takeover in [false, true] {
        if takeover {
            state.cua_turn = Some(CuaTurnSummary {
                turn_id: "turn".into(),
                tool_call_id: "tool".into(),
            });
        }
        let capsule = frame(&state, IslandMode::Compact, 1.5, false);
        assert!(has(&capsule, NotchHit::Mic));
        for mode in [IslandMode::Compact, IslandMode::Expanded] {
            for scale in [1., 1.5, 2.] {
                let controls = frame(&state, mode, scale, false);
                assert!(has(&controls, NotchHit::Stop));
                assert_eq!(has(&controls, NotchHit::Takeover), takeover);
                assert!(has(&controls, NotchHit::Mic));
            }
        }
        assert!(capsule
            .texts
            .iter()
            .any(|line| line.text.contains("帮我整理下载目录")));
        assert_eq!(capsule.input_rect, None);
    }
}

#[test]
fn expanded_has_real_space_for_three_rows_and_separate_editing() {
    let mut state = MinimalShellState::new();
    state.locale = LocaleKind::ZhCn;
    state.theme = ThemeKind::Dark;
    let empty_expanded = frame(&state, IslandMode::Expanded, 1.0, false);
    for name in ["计划", "工具", "回复"] {
        assert!(!empty_expanded.texts.iter().any(|line| line.text == name));
    }
    assert!(has(&empty_expanded, NotchHit::DraftBox));
    assert!(has(&empty_expanded, NotchHit::Submit));

    state.plan_summary = Some("第一步".into());
    state.tool_summary = Some("读取文件".into());
    state.reply_summary = Some("已完成".into());
    let expanded = frame(&state, IslandMode::Expanded, 1.0, false);
    let input = expanded.input_rect.unwrap();
    for name in ["计划", "工具", "回复"] {
        assert!(expanded
            .texts
            .iter()
            .any(|line| line.text == name && line.rect.y + line.rect.h < input.y));
    }
    assert!(has(&expanded, NotchHit::DraftBox));
    assert!(has(&expanded, NotchHit::Submit));
}

#[test]
fn approval_keeps_live_subtitles_and_mic_stop_clear_of_the_decision() {
    let mut state = speaking();
    state.pending_approval = Some(PendingApprovalSummary {
        interaction_id: "review".into(),
        summary: "移动这 18 个文件？".into(),
        scope_display_name: "下载".into(),
        allow_once_option_id: Some("once".into()),
        deny_option_id: Some("deny".into()),
    });
    state.active_foreground_execution_id = Some("running".into());
    for interruption in [NotchHit::Stop, NotchHit::Takeover] {
        if interruption == NotchHit::Takeover {
            state.cua_turn = Some(CuaTurnSummary {
                turn_id: "turn".into(),
                tool_call_id: "call".into(),
            });
        }
        let capsule = frame(&state, IslandMode::Compact, 1.25, false);
        for hit in [NotchHit::DenyApproval, NotchHit::ApproveOnce, interruption] {
            assert!(has(&capsule, hit), "{hit:?}");
        }
        // 说话时右侧方块必须停整个任务，左侧麦克风仍可单独结束录音。
        assert!(capsule
            .hits
            .iter()
            .any(|r| r.hit == NotchHit::Stop && r.rect.x > capsule.width as f32 / 3.));
        assert!(has(&capsule, NotchHit::Mic));
        for text in ["移动这 18 个文件？", "帮我整理下载目录"] {
            assert!(capsule.texts.iter().any(|t| t.text == text));
        }
        let growing = render_island(
            &state,
            IslandMode::Compact,
            &IslandMotion::new(330., 56.),
            NotchDetail::Compact,
            &[0.; 12],
            NotchHit::None,
            1.,
            false,
        );
        assert!(has(&growing, NotchHit::Mic));
        assert!(has(&growing, interruption));
        assert!(!has(&growing, NotchHit::ApproveOnce));
    }
}

#[test]
fn pending_send_is_stoppable_before_the_first_execution_projection() {
    let mut state = speaking();
    state.pending_submit_request_id = Some("pending".into());
    for mode in [IslandMode::Compact, IslandMode::Expanded] {
        let controls = frame(&state, mode, 1.25, false);
        assert!(has(&controls, NotchHit::Stop));
        assert!(!has(&controls, NotchHit::Takeover));
    }
}

#[test]
fn unconfirmed_stop_remains_legible_next_to_independent_device_takeover() {
    use lcode_dive::protocol::{ControlAckStatus, ControlKind, HostToAssistantMessage};
    let mut state = speaking();
    state.cua_turn = Some(CuaTurnSummary {
        turn_id: "turn".into(),
        tool_call_id: "tool".into(),
    });
    state.active_foreground_execution_id = Some("execution".into());
    state.queue_task_stop("stop".into()).unwrap();
    state
        .handle_host_message(HostToAssistantMessage::ControlAck {
            request_id: "stop".into(),
            binding_id: "test".into(),
            binding_generation: 1,
            control_kind: ControlKind::Stop,
            status: ControlAckStatus::Unconfirmed,
            turn_id: None,
            reason_code: None,
        })
        .unwrap();
    for mode in [IslandMode::Compact, IslandMode::Expanded] {
        let f = frame(&state, mode, 1., false);
        assert!(has(&f, NotchHit::Stop) && has(&f, NotchHit::Takeover));
        let notice = f
            .texts
            .iter()
            .find(|t| t.text == "停止未确认，请重试")
            .unwrap();
        assert!(notice.rect.w >= 9. * 14.);
    }
}

#[test]
fn waveform_tracks_only_input_and_pause_between_sentences_does_not_hide_controls() {
    let mut state = speaking();
    let mode = IslandMode::Compact;
    let detail = NotchDetail::Compact;
    let (w, h) = target_logical_size(&state, mode, detail, false);
    let silence = render_island(
        &state,
        mode,
        &IslandMotion::new(w, h),
        detail,
        &[0.; 12],
        NotchHit::None,
        1.,
        false,
    );
    let talking = frame(&state, mode, 1., false);
    assert!(silence.pixmap.data() != talking.pixmap.data());
    state.voice_finishing = true;
    assert!(frame(&state, mode, 1., false)
        .texts
        .iter()
        .any(|r| r.text.contains("转写中")));
    state.active_dictation = None;
    state.voice_finishing = false;
    state.last_voice_text = Some("完成第一句".into());
    let waiting = frame(&state, mode, 1., false);
    assert!(has(&waiting, NotchHit::Mic));
    for text in ["聆听中", "完成第一句"] {
        assert!(waiting.texts.iter().any(|r| r.text == text));
    }
}

#[test]
fn expanded_progress_is_live_in_both_languages_and_all_controls_fit() {
    let mut state = speaking();
    state.plan_summary = Some("第一步".into());
    state.tool_summary = Some("查看目录".into());
    state.reply_summary = Some("找到 3 个文件".into());
    for (locale, theme, scale) in [
        (LocaleKind::ZhCn, ThemeKind::Light, 1.),
        (LocaleKind::EnUs, ThemeKind::Dark, 1.75),
    ] {
        state.locale = locale;
        state.theme = theme;
        let expanded = frame(&state, IslandMode::Expanded, scale, false);
        for text in ["第一步", "查看目录", "找到 3 个文件", "帮我整理下载目录"]
        {
            assert!(expanded.texts.iter().any(|r| r.text == text));
        }
        for r in expanded
            .texts
            .iter()
            .map(|t| t.rect)
            .chain(expanded.hits.iter().map(|h| h.rect))
        {
            assert!(r.x >= 0. && r.y >= 0. && r.w > 0. && r.h > 0.);
            assert!(r.x + r.w <= expanded.width as f32 && r.y + r.h <= expanded.height as f32);
        }
        for hit in [
            NotchHit::Mic,
            NotchHit::OpenSession,
            NotchHit::ToggleExpand,
            NotchHit::Submit,
            NotchHit::DraftBox,
        ] {
            assert!(has(&expanded, hit));
        }
    }
}
