use lcode_dive::protocol::*;
use lcode_dive::state::{LocalVoiceReflex, MinimalShellState};

fn listening() -> MinimalShellState {
    let mut state = MinimalShellState::new();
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
    state.assistant_prefs.voice_auto_submit = true;
    state.assistant_prefs.smooth_action_mode = true;
    state.set_draft("保留的手写草稿");
    state.queue_dictation_start("mic", "first").unwrap();
    state.drain_next_outbound();
    state
}

fn transcript(s: &mut MinimalShellState, id: &str, seq: u64, kind: DictationEventKind, text: &str) {
    s.handle_host_message(HostToAssistantMessage::DictationEvent {
        binding_id: "test".into(),
        binding_generation: 1,
        attempt_id: id.into(),
        channel_generation: 1,
        event_seq: seq,
        kind,
        text: Some(text.into()),
        channel_label: None,
        reason_code: None,
    })
    .unwrap();
}

#[test]
fn voice_final_must_not_rewrite_the_edit_or_replay_after_cancel() {
    let mut state = listening();
    transcript(
        &mut state,
        "first",
        1,
        DictationEventKind::Final,
        "打开计算器",
    );
    assert_eq!(state.draft_text, "保留的手写草稿");
    assert!(state.pending_auto_submit);
    state.queue_dictation_cancel("cancel", "first").unwrap();
    assert!(!state.pending_auto_submit);
    transcript(
        &mut state,
        "first",
        2,
        DictationEventKind::Final,
        "打开计算器",
    );
    assert!(!state.pending_auto_submit);
    assert!(state.active_dictation.is_none());
}

#[test]
fn finish_must_follow_last_audio_packet() {
    let mut state = listening();
    state
        .queue_dictation_audio("first", 0, "AAA=".into())
        .unwrap();
    state.queue_dictation_finish("end", "first").unwrap();
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::DictationAudio { .. })
    ));
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::DictationFinish { .. })
    ));
}

#[test]
fn stopping_pending_submission_does_not_become_another_voice_command() {
    let mut state = listening();
    state.queue_submit("send").unwrap();
    state.drain_next_outbound();
    transcript(&mut state, "first", 1, DictationEventKind::Final, "停止");
    assert_eq!(
        state.pending_voice_reflex,
        Some(LocalVoiceReflex::StopOrTakeover)
    );
    assert!(!state.pending_auto_submit);
}

#[test]
fn active_task_blocks_new_session_and_retains_the_stop_target() {
    let mut state = listening();
    state.active_foreground_execution_id = Some("old".into());
    assert_eq!(state.queue_reset_session("new"), Err(BridgeErrorCode::Busy));
    assert_eq!(state.active_foreground_execution_id.as_deref(), Some("old"));
    assert!(state.drain_next_outbound().is_none());
}

#[test]
fn interim_stop_preempts_work_but_must_never_approve_or_submit() {
    let mut state = listening();
    state.active_foreground_execution_id = Some("busy".into());
    transcript(&mut state, "first", 1, DictationEventKind::Interim, "确认");
    assert!(state.pending_voice_reflex.is_none());
    transcript(
        &mut state,
        "first",
        2,
        DictationEventKind::Interim,
        "停止！",
    );
    assert_eq!(
        state.pending_voice_reflex.take(),
        Some(LocalVoiceReflex::StopOrTakeover)
    );
    transcript(&mut state, "first", 3, DictationEventKind::Final, "停止");
    assert!(state.pending_voice_reflex.is_none());
    assert!(!state.pending_auto_submit);
}

#[test]
fn two_sentences_survive_the_previous_turn_finishing_without_streaming_idle_audio() {
    use lcode_dive::audio::{ConversationBuffer, EncodedAudioPacket};
    let mut stream = ConversationBuffer::default();
    let packet = |level| EncodedAudioPacket {
        seq: 999,
        pcm_s16le: vec![0, 0],
        rms_level: level,
    };
    for _ in 0..1300 {
        stream.push(packet(0.001)).unwrap();
    }
    assert!(stream.pop().is_none());
    for _ in 0..2 {
        for _ in 0..6 {
            stream.push(packet(0.18)).unwrap();
        }
        for _ in 0..10 {
            stream.push(packet(0.0)).unwrap();
        }
    }
    for _ in 0..2 {
        let mut frames = 0;
        while let Some((pkt, end)) = stream.pop() {
            assert_eq!(pkt.seq, frames);
            frames += 1;
            if end {
                break;
            }
        }
        assert!((15..=22).contains(&frames));
    }
    assert!(stream.pop().is_none());
}

#[test]
fn spoken_command_is_submitted_separately_and_ack_preserves_typed_edits() {
    let mut state = listening();
    transcript(
        &mut state,
        "first",
        1,
        DictationEventKind::Final,
        "打开计算器",
    );
    state.queue_voice_submit("request").unwrap();
    assert!(
        matches!(state.drain_next_outbound(),Some(AssistantToHostMessage::Submit{text,..}) if text=="打开计算器")
    );
    assert!(state.queue_voice_submit("again").is_err());
    state.set_draft("修改过的手写草稿");
    state
        .handle_host_message(HostToAssistantMessage::SubmitAck {
            request_id: "request".into(),
            binding_id: "test".into(),
            binding_generation: 1,
            status: SubmitAckStatus::Accepted,
            reason_code: None,
            command_id: None,
        })
        .unwrap();
    assert_eq!(state.draft_text, "修改过的手写草稿");
    assert!(state.drain_next_outbound().is_none());
}

#[test]
fn approval_requires_an_explicit_final_from_the_same_live_request() {
    for (before, after, phrase, allow) in [
        (None, Some("A"), "确认", false),
        (Some("A"), Some("B"), "确认", false),
        (Some("A"), None, "确认", false),
        (Some("A"), Some("A"), "好", false),
        (Some("A"), Some("A"), "确认？", false),
        (Some("A"), Some("A"), "允许一次。", true),
    ] {
        let mut state = listening();
        state.bind_voice_approval(before.map(str::to_owned));
        state.pending_approval = after.map(|id| PendingApprovalSummary {
            interaction_id: id.into(),
            summary: "action".into(),
            scope_display_name: "window".into(),
            allow_once_option_id: Some("once".into()),
            deny_option_id: Some("deny".into()),
        });
        transcript(&mut state, "first", 1, DictationEventKind::Interim, "确认");
        assert!(state.pending_voice_reflex.is_none());
        transcript(&mut state, "first", 2, DictationEventKind::Final, phrase);
        assert_eq!(
            state.pending_voice_reflex,
            allow.then_some(LocalVoiceReflex::ResolveApproval(
                ApprovalDecision::AllowOnce
            )),
            "{phrase}"
        );
        assert!(!state.pending_auto_submit, "{phrase}");
    }
}

#[test]
fn stop_listening_never_becomes_a_new_command_or_approves_anything() {
    for command in ["停止", "结束对话。", "stop listening"] {
        let mut state = listening();
        state.continuous_listening = true;
        transcript(&mut state, "first", 1, DictationEventKind::Final, command);
        assert!(state.voice_exit_requested);
        assert!(!state.pending_auto_submit);
        state.queue_dictation_cancel("exit", "first").unwrap();
        assert!(!state.continuous_listening);
    }
}

#[test]
fn strict_target_mode_and_draft_only_dictation_never_start_continuous_listening() {
    let mut state = listening();
    state.assistant_prefs.vad_silence_auto_stop = true;
    assert!(state.continuous_voice_allowed());
    state.assistant_prefs.smooth_action_mode = false;
    state.set_mode(AssistantMode::Act);
    assert!(!state.continuous_voice_allowed());
    state.set_mode(AssistantMode::Ask);
    assert!(state.continuous_voice_allowed());
    state.assistant_prefs.voice_auto_submit = false;
    assert!(!state.continuous_voice_allowed());
    transcript(
        &mut state,
        "first",
        1,
        DictationEventKind::Final,
        "打开计算器",
    );
    assert_eq!(state.draft_text, "保留的手写草稿打开计算器");
    assert!(!state.pending_auto_submit);
}

#[test]
fn partial_stop_does_not_swallow_final_mic_exit() {
    let mut state = listening();
    state.continuous_listening = true;
    state.active_foreground_execution_id = Some("active".into());
    transcript(&mut state, "first", 1, DictationEventKind::Interim, "停止");
    assert_eq!(
        state.pending_voice_reflex.take(),
        Some(LocalVoiceReflex::StopOrTakeover)
    );
    transcript(
        &mut state,
        "first",
        2,
        DictationEventKind::Final,
        "停止聆听",
    );
    assert!(state.voice_exit_requested);
    assert!(!state.pending_auto_submit);
}

#[test]
fn user_input_and_draft_mode_must_not_allow_voice_approval() {
    for draft_only in [false, true] {
        let mut state = listening();
        state.assistant_prefs.voice_auto_submit = !draft_only;
        state.pending_approval = Some(PendingApprovalSummary {
            interaction_id: "prompt".into(),
            summary: "question".into(),
            scope_display_name: "scope".into(),
            allow_once_option_id: draft_only.then(|| "once".into()),
            deny_option_id: draft_only.then(|| "deny".into()),
        });
        state.bind_voice_approval(Some("prompt".into()));
        transcript(&mut state, "first", 1, DictationEventKind::Final, "确认");
        assert!(state.pending_voice_reflex.is_none());
        assert!(!state.pending_auto_submit);
        if draft_only {
            assert!(state.draft_text.ends_with("确认"));
        } else {
            assert!(state
                .queue_resolve_approval("approve", ApprovalDecision::AllowOnce)
                .is_err());
        }
    }
}

#[test]
fn filler_utterances_do_not_trigger_auto_submit() {
    for filler in ["呃。", "嗯", "啊！", "um...", "hmm"] {
        let mut state = listening();
        transcript(&mut state, "first", 1, DictationEventKind::Final, filler);
        assert!(
            !state.pending_auto_submit,
            "filler utterance {filler:?} should not submit"
        );
    }
}
