use lcode_dive::{protocol::*, state::MinimalShellState};

fn bound() -> MinimalShellState {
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
    state.locale = LocaleKind::ZhCn;
    state.set_draft("draft");
    state
}

fn ack(state: &mut MinimalShellState, id: &str, status: ControlAckStatus, reason: Option<&str>) {
    state
        .handle_host_message(HostToAssistantMessage::ControlAck {
            request_id: id.into(),
            binding_id: "test".into(),
            binding_generation: 1,
            control_kind: ControlKind::Stop,
            status,
            reason_code: reason.map(str::to_owned),
            turn_id: None,
        })
        .unwrap();
}

fn progress(state: &mut MinimalShellState, seq: u64, exec: Option<&str>) {
    turn_progress(state, seq, exec, None)
}

fn submit_ack(s: &mut MinimalShellState, id: &str, interrupted: bool) {
    s.handle_host_message(HostToAssistantMessage::SubmitAck {
        request_id: id.into(),
        binding_id: "test".into(),
        binding_generation: 1,
        status: SubmitAckStatus::Accepted,
        reason_code: interrupted.then(|| "previous_task_interrupted".to_owned()),
        command_id: None,
    })
    .unwrap();
}

#[test]
fn old_terminal_does_not_settle_replacement_and_idle_notice_never_replays() {
    let mut s = bound();
    progress(&mut s, 1, Some("old"));
    s.queue_submit("middle").unwrap();
    s.drain_next_outbound();
    s.set_draft("newest");
    s.queue_submit("latest").unwrap();
    assert!(
        matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Submit{request_id,..}) if request_id=="latest")
    );
    submit_ack(&mut s, "latest", true);
    progress(&mut s, 2, None);
    assert!(s.has_stoppable_work());
    assert!(s.last_status_notice.is_none());
    progress(&mut s, 3, Some("new"));
    assert!(s.last_status_notice.is_none());
    submit_ack(&mut s, "middle", false);
    progress(&mut s, 4, None);
    assert!(!s.has_stoppable_work());
    assert!(s
        .last_status_notice
        .as_deref()
        .is_some_and(|msg| msg.contains("已优先处理新指令")));
    use lcode_dive::notch_ui::{
        render_island, target_logical_size, IslandMode, IslandMotion, NotchDetail, NotchHit,
    };
    s.continuous_listening = true;
    for mode in [IslandMode::Compact, IslandMode::Expanded] {
        let detail = NotchDetail::Compact;
        let (w, h) = target_logical_size(&s, mode, detail, false);
        let frame = render_island(
            &s,
            mode,
            &IslandMotion::new(w, h),
            detail,
            &[0.; 12],
            NotchHit::None,
            1.,
            false,
        );
        assert!(frame
            .texts
            .iter()
            .any(|line| line.text.contains("已优先处理新指令") && line.rect.w >= 12. * 11.5));
    }
    assert!(s.drain_next_outbound().is_none());
    assert!(s.showing_interruption());
    s.last_status_notice = Some("后续状态".into());
    progress(&mut s, 5, None);
    assert_eq!(s.last_status_notice.as_deref(), Some("后续状态"));
    assert!(!s.showing_interruption());
    s.set_draft("unrelated");
    s.queue_submit("other").unwrap();
    assert!(s.last_status_notice.is_none());
}

#[test]
fn reset_draft_accepts_immediate_replacement_without_waiting_for_creation_ack() {
    let mut s = bound();
    s.queue_reset_session("reset").unwrap();
    s.drain_next_outbound();
    s.handle_host_message(HostToAssistantMessage::ControlAck {
        request_id: "reset".into(),
        binding_id: "test".into(),
        binding_generation: 1,
        control_kind: ControlKind::ResetSession,
        status: ControlAckStatus::Accepted,
        turn_id: None,
        reason_code: None,
    })
    .unwrap();
    s.set_draft("旧指令");
    s.queue_submit("create").unwrap();
    s.drain_next_outbound();
    s.set_draft("新指令");
    s.queue_submit("last").unwrap();
    assert!(
        matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Submit{request_id,..}) if request_id=="last")
    );
    submit_ack(&mut s, "create", false);
    assert_eq!(s.pending_submit_request_id.as_deref(), Some("last"));
    assert!(s.drain_next_outbound().is_none());
}

#[test]
fn stop_ignores_late_submit_ack_even_before_the_cancellation_ack() {
    for newer_unsent in [false, true] {
        let mut s = bound();
        s.queue_submit("sent").unwrap();
        s.drain_next_outbound();
        if newer_unsent {
            s.set_draft("新草稿");
            s.queue_submit("latest").unwrap();
        }
        s.queue_task_stop("stop".into()).unwrap();
        assert!(
            matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::CancelSubmission{expected_submit_request_id,..}) if expected_submit_request_id=="sent")
        );
        submit_ack(&mut s, "sent", true);
        submit_ack(&mut s, "latest", true);
        assert!(s.last_submit_status.is_none());
        assert_eq!(s.draft_text, if newer_unsent { "新草稿" } else { "draft" });
        assert_eq!(s.stop_caption(), Some("正在停止…"));
        ack(
            &mut s,
            "stop",
            ControlAckStatus::Accepted,
            Some("submission_cancelled"),
        );
        assert!(!s.has_stoppable_work());
        assert!(s.drain_next_outbound().is_none());
    }
}

#[test]
fn priority_control_and_unbinding_clear_all_staged_candidates() {
    for action in ["stop", "takeover", "disconnect", "rebind"] {
        let mut s = bound();
        s.queue_submit("first").unwrap();
        s.drain_next_outbound();
        s.set_draft("new");
        s.queue_submit("waiting").unwrap();
        match action {
            "stop" => s.queue_task_stop("stop".into()).unwrap(),
            "takeover" => s.queue_takeover("take", "turn").unwrap(),
            "disconnect" => s.on_disconnect(),
            _ => s
                .handle_host_message(HostToAssistantMessage::BindingUpdated {
                    binding_id: "other".into(),
                    binding_generation: 2,
                    state: BindingStateKind::Bound,
                    reason: None,
                    workspace_display_name: None,
                    session_display_name: None,
                    mode_capabilities: ModeCapabilities::default(),
                })
                .map(|_| ())
                .unwrap(),
        }
        if action != "disconnect" {
            submit_ack(&mut s, "first", false);
        }
        while let Some(msg) = s.drain_next_outbound() {
            assert!(is_priority_control(&msg));
        }
        assert_eq!(s.draft_text, "new");
    }
}

#[test]
fn stop_cancels_the_new_request_when_prior_execution_was_projected_late() {
    for (first_accepted, latest_accepted) in [(false, false), (true, false), (true, true)] {
        let mut s = bound();
        s.queue_submit("first").unwrap();
        s.drain_next_outbound();
        if first_accepted {
            submit_ack(&mut s, "first", false);
        }
        s.set_draft("最新指令");
        s.queue_submit("latest").unwrap();
        s.drain_next_outbound();
        progress(&mut s, 1, Some("late-first"));
        if latest_accepted {
            submit_ack(&mut s, "latest", true);
        }
        s.queue_task_stop("stop".into()).unwrap();
        assert!(
            matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Stop{expected_foreground_execution_id,..}) if expected_foreground_execution_id=="late-first")
        );
        assert!(
            matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::CancelSubmission{expected_submit_request_id,..}) if expected_submit_request_id=="latest")
        );
        submit_ack(&mut s, "latest", true);
        progress(&mut s, 2, None);
        assert_eq!(s.draft_text, if latest_accepted { "" } else { "最新指令" });
        assert!(!s.has_stoppable_work());
        assert!(s.drain_next_outbound().is_none());
    }
}

#[test]
fn stop_during_preemption_cancels_the_latest_submission_and_original_execution() {
    let mut s = bound();
    progress(&mut s, 1, Some("old"));
    s.queue_submit("replacing").unwrap();
    s.drain_next_outbound();
    s.queue_task_stop("stop".into()).unwrap();
    assert!(
        matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Stop{expected_foreground_execution_id,..}) if expected_foreground_execution_id=="old")
    );
    assert!(
        matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::CancelSubmission{expected_submit_request_id,..}) if expected_submit_request_id=="replacing")
    );
    assert!(s.drain_next_outbound().is_none());
}

fn turn_progress(state: &mut MinimalShellState, seq: u64, exec: Option<&str>, turn: Option<&str>) {
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "test".into(),
            binding_generation: 1,
            progress_seq: seq,
            phase: if exec.is_some() || turn.is_some() {
                ProgressPhase::Running
            } else {
                ProgressPhase::Completed
            },
            active_foreground_execution_id: exec.map(str::to_owned),
            step_summary: None,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            target_app_display_name: None,
            cua_turn: turn.map(|id| CuaTurnSummary {
                turn_id: id.to_owned(),
                tool_call_id: "tool".into(),
            }),
            takeover_state: None,
            pending_approval: None,
        })
        .unwrap();
}

#[test]
fn stop_preempts_voice_and_seals_computer_even_when_the_ack_has_no_turn() {
    let mut s = bound();
    progress(&mut s, 1, Some("exec"));
    s.cua_turn = Some(CuaTurnSummary {
        turn_id: "turn".into(),
        tool_call_id: "tool".into(),
    });
    s.continuous_listening = true;
    s.pending_auto_submit = true;
    s.queue_task_stop("stop".into()).unwrap();
    s.queue_task_stop("again".into()).unwrap();
    assert!(!s.pending_auto_submit && !s.continuous_listening);
    assert!(
        matches!(s.drain_next_outbound(), Some(AssistantToHostMessage::Stop{request_id,expected_foreground_execution_id,..}) if request_id=="stop" && expected_foreground_execution_id=="exec")
    );
    assert!(
        matches!(s.drain_next_outbound(), Some(AssistantToHostMessage::TakeOverComputerUse{expected_turn_id,..}) if expected_turn_id=="turn")
    );
    assert_eq!(s.drain_next_outbound(), None);
    ack(&mut s, "old", ControlAckStatus::Rejected, None);
    assert_eq!(s.stop_caption(), Some("正在停止…"));
    ack(&mut s, "stop", ControlAckStatus::Accepted, None);
    assert_eq!(s.stop_caption(), Some("正在停止…"));
    assert_eq!(s.phase, ProgressPhase::Running);
    progress(&mut s, 2, None);
    assert!(s.stop_caption().is_none());
    ack(&mut s, "stop", ControlAckStatus::Rejected, None);
    assert!(s.stop_caption().is_none());
}

#[test]
fn turn_without_submit_only_stops_an_execution_projected_for_that_same_turn() {
    for next_turn in [Some("turn"), Some("other"), None] {
        let mut s = bound();
        turn_progress(&mut s, 1, None, Some("turn"));
        s.queue_task_stop("stop".into()).unwrap();
        assert!(
            matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::TakeOverComputerUse{expected_turn_id,..}) if expected_turn_id=="turn")
        );
        assert_eq!(s.drain_next_outbound(), None);
        turn_progress(&mut s, 2, Some("exec"), next_turn);
        if next_turn == Some("turn") {
            assert!(
                matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Stop{request_id,expected_foreground_execution_id,..}) if request_id=="stop" && expected_foreground_execution_id=="exec")
            );
            turn_progress(&mut s, 3, Some("exec"), next_turn);
        } else {
            assert!(s.stop_caption().is_none());
        }
        assert_eq!(s.drain_next_outbound(), None);
    }
}

#[test]
fn rejected_replacement_explains_what_was_not_released_and_preserves_input() {
    for (reason, zh, en) in [
        (
            "approval_pending",
            "请先处理当前审批，新指令未执行",
            "Review the pending request first. New command not run.",
        ),
        (
            "fault.command.sessionIdleTimeout",
            "上个任务尚未退出，新指令未执行",
            "Previous task still active. New command not run.",
        ),
        (
            "fault.command.cuaReleaseUnconfirmed",
            "键鼠释放未确认，新指令未执行",
            "Mouse/keyboard release unconfirmed. New command not run.",
        ),
        (
            "fault.command.cuaStaleTurn",
            "键鼠释放未确认，新指令未执行",
            "Mouse/keyboard release unconfirmed. New command not run.",
        ),
    ] {
        for (locale, expected) in [(LocaleKind::ZhCn, zh), (LocaleKind::EnUs, en)] {
            let mut s = bound();
            s.locale = locale;
            s.queue_submit("latest").unwrap();
            s.drain_next_outbound();
            s.handle_host_message(HostToAssistantMessage::SubmitAck {
                request_id: "latest".into(),
                binding_id: "test".into(),
                binding_generation: 1,
                status: SubmitAckStatus::Rejected,
                reason_code: Some(reason.into()),
                command_id: None,
            })
            .unwrap();
            assert_eq!(s.last_status_notice.as_deref(), Some(expected));
            assert_eq!(s.draft_text, "draft");
            assert!(s.drain_next_outbound().is_none());
        }
    }
}

#[test]
fn browser_target_rejection_requests_focusing_the_tab_to_keep() {
    let mut s = bound();
    s.queue_submit("submitted").unwrap();
    s.drain_next_outbound();
    s.handle_host_message(HostToAssistantMessage::SubmitAck {
        request_id: "submitted".into(),
        binding_id: "test".into(),
        binding_generation: 1,
        status: SubmitAckStatus::Rejected,
        reason_code: Some("browser_target_required".into()),
        command_id: None,
    })
    .unwrap();
    assert_eq!(
        s.last_status_notice.as_deref(),
        Some("请先切到要保留的浏览器标签页")
    );
    assert!(!s.has_stoppable_work());
}

#[test]
fn rejected_stop_can_retry_and_late_ack_does_not_affect_a_new_execution() {
    let mut s = bound();
    progress(&mut s, 1, Some("e1"));
    s.queue_task_stop("stop".into()).unwrap();
    s.drain_next_outbound();
    ack(&mut s, "stop", ControlAckStatus::Rejected, None);
    assert!(s.stop_caption().unwrap().contains("未确认"));
    s.queue_task_stop("retry".into()).unwrap();
    assert!(
        matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Stop{request_id,..}) if request_id=="retry")
    );
    s.handle_host_message(HostToAssistantMessage::Error {
        request_id: Some("retry".into()),
        code: BridgeErrorCode::StaleGeneration,
        message: "expired".into(),
    })
    .unwrap();
    assert!(s.stop_caption().unwrap().contains("未确认"));
    progress(&mut s, 2, Some("e2"));
    ack(&mut s, "retry", ControlAckStatus::Unconfirmed, None);
    assert!(s.stop_caption().is_none());
}

#[test]
fn cancellation_targets_only_the_bound_submission_before_projection() {
    for accepted in [false, true] {
        let mut s = bound();
        s.queue_submit("submitted").unwrap();
        s.drain_next_outbound();
        if accepted {
            s.handle_host_message(HostToAssistantMessage::SubmitAck {
                request_id: "submitted".into(),
                binding_id: "test".into(),
                binding_generation: 1,
                status: SubmitAckStatus::Accepted,
                reason_code: None,
                command_id: Some("command".into()),
            })
            .unwrap();
        }
        s.queue_task_stop("stop".into()).unwrap();
        let cancel = s.drain_next_outbound().unwrap();
        assert!(is_priority_control(&cancel));
        let json = serde_json::to_value(&cancel).unwrap();
        assert_eq!(json["type"], "assistant.cancelSubmission");
        assert_eq!(json["expectedSubmitRequestId"], "submitted");
        assert_eq!(
            parse_assistant_to_host_line(&json.to_string()).unwrap(),
            cancel
        );
        assert!(parse_assistant_to_host_line(&json.to_string().replace("submitted", "")).is_err());
        ack(
            &mut s,
            "stop",
            ControlAckStatus::Accepted,
            Some("submission_cancelled"),
        );
        assert!(!s.has_stoppable_work());
        if !accepted {
            assert_eq!(s.draft_text, "draft");
        }
    }
}

#[test]
fn stop_drops_an_unsent_submit_instead_of_replaying_it_after_release() {
    let mut s = bound();
    s.queue_submit("draft").unwrap();
    s.queue_task_stop("stop".into()).unwrap();
    assert_eq!(s.drain_next_outbound(), None);
    assert!(!s.has_stoppable_work());
    assert_eq!(s.draft_text, "draft");
}

#[test]
fn terminal_stop_does_not_revive_a_late_submission_receipt() {
    let mut s = bound();
    s.queue_submit("submitted").unwrap();
    s.drain_next_outbound();
    s.queue_task_stop("stop".into()).unwrap();
    s.drain_next_outbound();
    progress(&mut s, 1, Some("exec"));
    progress(&mut s, 2, None);
    s.handle_host_message(HostToAssistantMessage::SubmitAck {
        request_id: "submitted".into(),
        binding_id: "test".into(),
        binding_generation: 1,
        status: SubmitAckStatus::Accepted,
        reason_code: None,
        command_id: Some("command".into()),
    })
    .unwrap();
    assert!(!s.has_stoppable_work());
    assert_eq!(s.draft_text, "draft");
    s.queue_reset_session("next").unwrap();
}

#[test]
fn reset_requires_a_matching_receipt_and_never_clears_a_live_execution() {
    for (id, status, busy) in [
        ("old", ControlAckStatus::Accepted, false),
        ("reset", ControlAckStatus::Rejected, true),
        ("reset", ControlAckStatus::Accepted, false),
    ] {
        let mut s = bound();
        s.reply_summary = Some("answer".into());
        s.queue_reset_session("reset").unwrap();
        assert_eq!(s.reply_summary.as_deref(), Some("answer"));
        assert!(matches!(
            s.drain_next_outbound(),
            Some(AssistantToHostMessage::ResetSession { .. })
        ));
        assert_eq!(s.queue_submit("race"), Err(BridgeErrorCode::Busy));
        if busy {
            progress(&mut s, 1, Some("active"));
        }
        s.handle_host_message(HostToAssistantMessage::ControlAck {
            request_id: id.into(),
            binding_id: "test".into(),
            binding_generation: 1,
            control_kind: ControlKind::ResetSession,
            status,
            turn_id: None,
            reason_code: busy.then(|| "execution_active".into()),
        })
        .unwrap();
        if busy {
            assert_eq!(s.last_status_notice.as_deref(), Some("请先停止当前任务"));
            s.queue_task_stop("stop".into()).unwrap();
            assert!(
                matches!(s.drain_next_outbound(),Some(AssistantToHostMessage::Stop{expected_foreground_execution_id,..}) if expected_foreground_execution_id=="active")
            );
        } else if id == "old" {
            assert_eq!(s.reply_summary.as_deref(), Some("answer"));
        } else {
            assert!(s.reply_summary.is_none());
            s.queue_submit("new").unwrap();
        }
    }
}
