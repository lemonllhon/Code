use super::*;
use crate::protocol::{BindingSummary, DictationEventKind, ModeCapabilities};
fn fixture() -> (WindowRuntime, mpsc::Receiver<AssistantToHostMessage>) {
    let (stdout_tx, rx) = mpsc::channel();
    let mut state = MinimalShellState::new();
    state.handshake_accepted = true;
    state.binding_active = true;
    state.binding = Some(BindingSummary {
        binding_id: "bind".into(),
        binding_generation: 1,
        mode_capabilities: ModeCapabilities {
            ask: true,
            look: true,
            act: true,
        },
    });
    state.assistant_prefs.voice_auto_submit = true;
    state.assistant_prefs.smooth_action_mode = true;
    state.assistant_prefs.vad_silence_auto_stop = true;
    state.selected_mode = AssistantMode::Auto;
    state.continuous_listening = true;
    let rt = WindowRuntime {
        state,
        mode: IslandMode::Compact,
        motion: IslandMotion::new(IDLE_W, IDLE_H),
        last_tick: Instant::now(),
        anim_running: false,
        hovered_window: false,
        hovered_hit: NotchHit::None,
        scale: 1.,
        placement: NotchPlacement::Top,
        always_on_top: true,
        detail: NotchDetail::Detailed,
        waveform_bars: [0.0; 12],
        last_frame: None,
        input_overlay: None,
        overlay_state: OverlayState::new(),
        screen_overlay: None,
        start_instant: Instant::now(),
        last_synced_draft_ver: 0,
        mic: Some(MicCaptureHandle::simulated()),
        vad: SpeechEndpointDetector::new(),
        conversation: Default::default(),
        approval_at_onset: None,
        pending_approval_by_sentence: Default::default(),
        active_attempt_id: None,
        req_counter: 0,
        press: None,
        pos: (0, 0),
        bridge_rx: mpsc::channel().1,
        stdout_tx,
    };
    (rt, rx)
}

fn event(rt: &mut WindowRuntime, kind: DictationEventKind, seq: u64, text: &str) {
    let attempt_id = rt.active_attempt_id.clone().unwrap();
    rt.state
        .handle_host_message(HostToAssistantMessage::DictationEvent {
            binding_id: "bind".into(),
            binding_generation: 1,
            attempt_id,
            channel_generation: 1,
            event_seq: seq,
            kind,
            text: Some(text.into()),
            channel_label: None,
            reason_code: None,
        })
        .unwrap();
    on_voice_update(HWND::default(), rt);
    flush_to_stdout(rt);
}
fn utterance(rt: &mut WindowRuntime) {
    for i in 0..15 {
        handle_audio(
            rt,
            CaptureEvent::Packet(EncodedAudioPacket {
                seq: i,
                pcm_s16le: vec![0; 3200],
                rms_level: if i < 5 { 0.2 } else { 0.0 },
            }),
        );
    }
}

#[test]
fn edit_focus_returns_on_valid_submit_but_not_on_an_empty_draft() {
    use crate::native_input::focus_tests::*;
    let (mut rt, rx) = fixture();
    rt.anim_running = true;
    click_edit();
    submit_draft(HWND::default(), &mut rt);
    assert!(rx.try_recv().is_err());
    assert_editing();
    rt.state.set_draft("输入 123");
    submit_draft(HWND::default(), &mut rt);
    assert!(matches!(
        rx.try_recv().unwrap(),
        AssistantToHostMessage::Submit { .. }
    ));
    assert_returned_once();
}

#[test]
fn edit_focus_returns_when_switching_to_voice() {
    use crate::native_input::focus_tests::*;
    let (mut rt, rx) = fixture();
    rt.anim_running = true;
    rt.state.voice_summary = Some(crate::protocol::VoiceSummary {
        enabled: true,
        available: true,
        primary_channel_label: None,
        fallback_count: 0,
    });
    click_edit();
    toggle_mic_capture(HWND::default(), &mut rt);
    assert!(matches!(
        rx.try_recv().unwrap(),
        AssistantToHostMessage::DictationStart { .. }
    ));
    assert_returned_once();
}

#[test]
fn edit_focus_returns_when_collapsing_without_sending() {
    use crate::native_input::focus_tests::*;
    let (mut rt, rx) = fixture();
    click_edit();
    let frame = render_island(
        &rt.state,
        rt.mode,
        &rt.motion,
        rt.detail,
        &rt.waveform_bars,
        rt.hovered_hit,
        rt.scale,
        false,
    );
    sync_native_input(&mut rt, &frame, 0, 0, false);
    sync_native_input(&mut rt, &frame, 0, 0, false);
    assert_returned_once();
    assert!(rx.try_recv().is_err());
}

#[test]
fn target_rejection_after_recording_ends_keeps_the_notice_in_view() {
    let (mut rt, _) = fixture();
    stop_mic_if_any(&mut rt, true);
    rt.state.last_submit_status = Some(crate::protocol::SubmitAckStatus::Rejected);
    rt.state.last_status_notice = Some("请先切到要保留的浏览器标签页".into());
    assert_eq!(collapse_target(&rt.state), IslandMode::Compact);
    rt.state.last_status_notice = None;
    assert_eq!(collapse_target(&rt.state), IslandMode::Idle);
}

#[test]
fn click_and_voice_stop_interrupt_computer_use_before_releasing_or_renewing_mic() {
    use AssistantToHostMessage::*;
    use DictationEventKind::{Final, Interim, Ready};
    for spoken in [false, true] {
        let (mut rt, rx) = fixture();
        rt.state.active_foreground_execution_id = Some("current".into());
        rt.state.cua_turn = Some(crate::protocol::CuaTurnSummary {
            turn_id: "turn".into(),
            tool_call_id: "tool".into(),
        });
        start_attempt(&mut rt);
        assert!(matches!(rx.try_recv().unwrap(), DictationStart { .. }));
        event(&mut rt, Ready, 0, "");
        if spoken {
            event(&mut rt, Interim, 1, "停止");
        } else {
            stop_task(&mut rt, false);
        }
        assert!(
            matches!(rx.try_recv().unwrap(),Stop{expected_foreground_execution_id,..} if expected_foreground_execution_id=="current")
        );
        assert!(
            matches!(rx.try_recv().unwrap(),TakeOverComputerUse{expected_turn_id,..} if expected_turn_id=="turn")
        );
        if spoken {
            assert!(matches!(rx.try_recv().unwrap(), DictationFinish { .. }));
            event(&mut rt, Final, 2, "打开计算器");
            assert!(matches!(rx.try_recv().unwrap(), DictationStart { .. }));
        } else {
            assert!(matches!(rx.try_recv().unwrap(), DictationCancel { .. }));
            assert!(rt.mic.is_none() && rt.active_attempt_id.is_none());
        }
        assert!(rx.try_recv().is_err());
    }
}

#[test]
fn native_conversation_sends_new_final_while_previous_submit_is_unacknowledged() {
    use AssistantToHostMessage::*;
    use DictationEventKind::{Final, Interim};
    let (mut rt, rx) = fixture();
    rt.state.set_draft("开始");
    rt.state.queue_submit("create").unwrap();
    rt.state.drain_next_outbound();
    rt.state
        .handle_host_message(HostToAssistantMessage::SubmitAck {
            request_id: "create".into(),
            binding_id: "bind".into(),
            binding_generation: 1,
            status: crate::protocol::SubmitAckStatus::Accepted,
            reason_code: None,
            command_id: None,
        })
        .unwrap();
    rt.state.set_draft("不要动这份草稿");
    start_attempt(&mut rt);
    assert!(matches!(rx.try_recv().unwrap(), DictationStart { .. }));
    for line in ["打开浏览器", "切换到下一个标签页", "滚动到顶部"] {
        event(&mut rt, Interim, 1, line);
        assert!(rx.try_recv().is_err());
        event(&mut rt, Final, 2, line);
        assert!(matches!(rx.try_recv().unwrap(), Submit{text,..} if text==line));
        assert!(matches!(rx.try_recv().unwrap(), DictationStart { .. }));
        assert!(rx.try_recv().is_err());
    }
    assert_eq!(rt.state.draft_text, "不要动这份草稿");
}

#[test]
fn native_conversation_sends_once_buffers_interruption_and_stops_without_touching_devices() {
    use AssistantToHostMessage::*;
    use DictationEventKind::{Final, Interim, Ready};
    let (mut rt, rx) = fixture();
    start_attempt(&mut rt);
    assert!(matches!(
        rx.try_recv().unwrap(),
        DictationStart {
            continuous: Some(true),
            ..
        }
    ));
    event(&mut rt, Ready, 0, "");
    utterance(&mut rt);
    for i in 0..15 {
        assert!(matches!(rx.try_recv().unwrap(),DictationAudio{seq,..} if seq==i));
    }
    assert!(matches!(rx.try_recv().unwrap(), DictationFinish { .. }));
    utterance(&mut rt);
    assert!(rx.try_recv().is_err());
    event(&mut rt, Final, 1, "打开计算器");
    assert!(
        matches!(rx.try_recv().unwrap(), Submit{text,mode:AssistantMode::Auto,..} if text=="打开计算器")
    );
    assert!(matches!(
        rx.try_recv().unwrap(),
        DictationStart {
            continuous: Some(true),
            ..
        }
    ));
    rt.state.active_foreground_execution_id = Some("exec".into());
    event(&mut rt, Ready, 0, "");
    assert!(matches!(
        rx.try_recv().unwrap(),
        DictationAudio { seq: 0, .. }
    ));
    assert!(matches!(rx.try_iter().last(), Some(DictationFinish { .. })));
    event(&mut rt, Interim, 1, "停止");
    assert!(matches!(rx.try_recv().unwrap(), Stop { .. }));
    event(&mut rt, Final, 2, "停止。");
    assert!(matches!(
        rx.try_recv().unwrap(),
        DictationStart {
            continuous: Some(true),
            ..
        }
    ));
    assert!(rx.try_recv().is_err());
    event(&mut rt, Ready, 0, "");
    utterance(&mut rt);
    assert!(matches!(rx.try_iter().last(), Some(DictationFinish { .. })));
    event(&mut rt, Final, 1, "结束对话");
    assert!(matches!(rx.try_recv().unwrap(), DictationCancel { .. }));
    assert!(rt.mic.is_none() && rt.active_attempt_id.is_none() && !rt.state.continuous_listening);
    assert!(rx.try_recv().is_err());
}
