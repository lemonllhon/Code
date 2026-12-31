use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use lcode_dive::audio::{SpeechEndpointDetector, VadDecision};
use lcode_dive::notch_ui::{
    render_island, render_notch, target_logical_size, IslandMode, IslandMotion, NotchDetail,
    NotchHit,
};
use lcode_dive::overlay::OverlayState;
use lcode_dive::protocol::{
    parse_assistant_to_host_line, parse_host_to_assistant_line, ApprovalDecision,
    AssistantCapability, AssistantMode, AssistantPrefsSummary, AssistantToHostMessage,
    BindingStateKind, BindingSummary, BoundsUpdateReason, BridgeErrorCode, CuaTurnSummary,
    DictationEventKind, DictationTriggerMode, HostToAssistantMessage, LocaleKind, ModeCapabilities,
    OverlayBoxStyle, OverlayEventPayload, PendingApprovalSummary, ProgressPhase, SelectedTarget,
    ShortcutActionKind, ShutdownReason, SubmitAckStatus, TakeoverPhase, TakeoverProjection,
    TargetCandidate, TargetPreviewMode, TargetPreviewStatus, TargetScope, ThemeKind, VoiceSummary,
    BRIDGE_PROTOCOL, BRIDGE_VERSION, MAX_AUDIO_PCM_BYTES, MAX_CONTROL_FRAME_BYTES,
};
use lcode_dive::state::{classify_local_voice_reflex, LocalVoiceReflex, MinimalShellState};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct FixturesFile {
    valid: Vec<ValidFixture>,
    invalid: Vec<InvalidFixture>,
}

#[derive(Deserialize)]
struct ValidFixture {
    name: String,
    direction: String,
    frame: Value,
}

#[derive(Deserialize)]
struct InvalidFixture {
    name: String,
    direction: String,
    #[serde(rename = "expectedCode")]
    expected_code: BridgeErrorCode,
    frame: Value,
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .expect("crates/lcode-dive should be two levels below repo root")
        .to_path_buf()
}

#[test]
fn golden_bridge_protocol_fixtures_match_typescript_contract() {
    let path = repo_root()
        .join("packages/shared/src/domains/desktop-assistant/bridgeProtocolFixtures.json");
    let raw = fs::read_to_string(&path).expect("read shared bridge fixtures");
    let fixtures: FixturesFile = serde_json::from_str(&raw).expect("parse fixtures json");

    assert!(fixtures.valid.len() >= 20);
    for item in fixtures.valid {
        let line = serde_json::to_string(&item.frame).unwrap();
        match item.direction.as_str() {
            "assistantToHost" => {
                parse_assistant_to_host_line(&line)
                    .unwrap_or_else(|e| panic!("valid fixture {} failed: {e:?}", item.name));
            }
            "hostToAssistant" => {
                parse_host_to_assistant_line(&line)
                    .unwrap_or_else(|e| panic!("valid fixture {} failed: {e:?}", item.name));
            }
            other => panic!("unexpected direction {other}"),
        }
    }

    assert!(fixtures.invalid.len() >= 12);
    for item in fixtures.invalid {
        let line = serde_json::to_string(&item.frame).unwrap();
        let err = match item.direction.as_str() {
            "assistantToHost" => parse_assistant_to_host_line(&line).unwrap_err(),
            "hostToAssistant" => parse_host_to_assistant_line(&line).unwrap_err(),
            other => panic!("unexpected direction {other}"),
        };
        assert_eq!(
            err.code, item.expected_code,
            "wrong error code for invalid fixture {}",
            item.name
        );
    }
}

#[test]
fn enforces_control_64kib_and_audio_3200b_limits() {
    let big_submit = serde_json::json!({
        "type": "assistant.submit",
        "requestId": "req-big",
        "bindingId": "bind-1",
        "bindingGeneration": 1,
        "draftVersion": 1,
        "text": "a".repeat(MAX_CONTROL_FRAME_BYTES),
        "mode": "ask"
    });
    let err = parse_assistant_to_host_line(&big_submit.to_string()).unwrap_err();
    assert_eq!(err.code, BridgeErrorCode::FrameTooLarge);

    let ok_pcm = STANDARD.encode(vec![0u8; MAX_AUDIO_PCM_BYTES]);
    let ok_audio = serde_json::json!({
        "type": "assistant.dictationAudio",
        "bindingId": "bind-1",
        "bindingGeneration": 1,
        "attemptId": "att-1",
        "seq": 1199,
        "pcmBase64": ok_pcm
    });
    assert!(parse_assistant_to_host_line(&ok_audio.to_string()).is_ok());

    let bad_pcm = STANDARD.encode(vec![0u8; MAX_AUDIO_PCM_BYTES + 2]);
    let bad_audio = serde_json::json!({
        "type": "assistant.dictationAudio",
        "bindingId": "bind-1",
        "bindingGeneration": 1,
        "attemptId": "att-1",
        "seq": 0,
        "pcmBase64": bad_pcm
    });
    let err = parse_assistant_to_host_line(&bad_audio.to_string()).unwrap_err();
    assert_eq!(err.code, BridgeErrorCode::AudioLimitExceeded);
}

#[test]
fn state_machine_enforces_handshake_gap_resync_priority_and_no_replay_on_disconnect() {
    let mut state = MinimalShellState::new();
    // Business frame before handshake must fail closed.
    let pre = state.handle_host_message(HostToAssistantMessage::Progress {
        binding_id: "bind-1".into(),
        binding_generation: 1,
        progress_seq: 1,
        phase: ProgressPhase::Running,
        plan_summary: None,
        tool_summary: None,
        reply_summary: None,
        reply_full: None,
        step_summary: None,
        target_app_display_name: None,
        active_foreground_execution_id: None,
        cua_turn: None,
        takeover_state: None,
        pending_approval: None,
    });
    assert_eq!(pre, Err(BridgeErrorCode::HandshakeRequired));

    // Accept handshake with ask-only capability.
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![
                AssistantCapability::Draft,
                AssistantCapability::Progress,
                AssistantCapability::VoiceCapture,
                AssistantCapability::Takeover,
            ],
            binding: Some(BindingSummary {
                binding_id: "bind-1".into(),
                binding_generation: 2,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: false,
                    act: false,
                },
            }),
        })
        .unwrap();

    // Disallowed mode is blocked before enqueueing.
    state.set_draft("帮我点这个按钮");
    state.set_mode(AssistantMode::Act);
    assert_eq!(
        state.queue_submit("req-act"),
        Err(BridgeErrorCode::ModeNotAllowed)
    );

    // Progress seq 1 then seq 3 triggers resyncRequest; stale generation 1 is dropped.
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-1".into(),
            binding_generation: 2,
            progress_seq: 1,
            phase: ProgressPhase::Running,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: None,
            target_app_display_name: None,
            active_foreground_execution_id: Some("exec-1".into()),
            cua_turn: Some(CuaTurnSummary {
                turn_id: "turn-1".into(),
                tool_call_id: "call-1".into(),
            }),
            takeover_state: None,
            pending_approval: None,
        })
        .unwrap();
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-1".into(),
            binding_generation: 1,
            progress_seq: 99,
            phase: ProgressPhase::Completed,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: None,
            target_app_display_name: None,
            active_foreground_execution_id: None,
            cua_turn: None,
            takeover_state: None,
            pending_approval: None,
        })
        .unwrap();
    assert_eq!(state.last_progress_seq, 1);

    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-1".into(),
            binding_generation: 2,
            progress_seq: 3,
            phase: ProgressPhase::Running,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: None,
            target_app_display_name: None,
            active_foreground_execution_id: Some("exec-1".into()),
            cua_turn: Some(CuaTurnSummary {
                turn_id: "turn-2".into(),
                tool_call_id: "call-2".into(),
            }),
            // Old turn-1 takeover receipt must NOT attach to turn-2.
            takeover_state: Some(TakeoverProjection {
                turn_id: "turn-1".into(),
                state: TakeoverPhase::Released,
                seq: 5,
                reason_code: None,
            }),
            pending_approval: None,
        })
        .unwrap();
    assert!(state.takeover_state.is_none());
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::ResyncRequest {
            last_progress_seq: 1,
            ..
        })
    ));

    // Dictation fallback clears interim; final only appends to local draft (never auto-submits).
    state.set_draft("");
    state.queue_dictation_start("start-1", "att-1").unwrap();
    state.drain_next_outbound();
    state
        .handle_host_message(HostToAssistantMessage::DictationEvent {
            binding_id: "bind-1".into(),
            binding_generation: 2,
            attempt_id: "att-1".into(),
            channel_generation: 0,
            event_seq: 0,
            kind: DictationEventKind::Interim,
            text: Some("旧通道".into()),
            channel_label: None,
            reason_code: None,
        })
        .unwrap();
    state
        .handle_host_message(HostToAssistantMessage::DictationEvent {
            binding_id: "bind-1".into(),
            binding_generation: 2,
            attempt_id: "att-1".into(),
            channel_generation: 1,
            event_seq: 0,
            kind: DictationEventKind::Fallback,
            text: None,
            channel_label: Some("Backup".into()),
            reason_code: None,
        })
        .unwrap();
    assert_eq!(state.active_dictation.as_ref().unwrap().interim_preview, "");
    state
        .handle_host_message(HostToAssistantMessage::DictationEvent {
            binding_id: "bind-1".into(),
            binding_generation: 2,
            attempt_id: "att-1".into(),
            channel_generation: 1,
            event_seq: 1,
            kind: DictationEventKind::Final,
            text: Some("先别提交".into()),
            channel_label: None,
            reason_code: None,
        })
        .unwrap();
    assert_eq!(state.draft_text, "先别提交");
    assert!(state.drain_next_outbound().is_none());

    // Priority takeover MUST overtake queued audio frames.
    for seq in 0..8 {
        state
            .enqueue_outbound(AssistantToHostMessage::DictationAudio {
                binding_id: "bind-1".into(),
                binding_generation: 2,
                attempt_id: "att-2".into(),
                seq,
                pcm_base64: STANDARD.encode([0u8; 32]),
            })
            .unwrap();
    }
    state.queue_takeover("req-to-1", "turn-2").unwrap();
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::TakeOverComputerUse { .. })
    ));

    // Disconnect clears remaining queues and settles pending submit to Unknown without replay.
    state.set_mode(AssistantMode::Ask);
    state.queue_submit("req-sub-1").unwrap();
    state.on_disconnect();
    assert_eq!(state.last_submit_status, Some(SubmitAckStatus::Unknown));
    assert!(state.drain_next_outbound().is_none());
    assert_eq!(state.phase, ProgressPhase::Disconnected);

    // Binding invalidation also clears active binding and rejects stale follow-ups.
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![AssistantCapability::Draft],
            binding: Some(BindingSummary {
                binding_id: "bind-1".into(),
                binding_generation: 3,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: false,
                    act: false,
                },
            }),
        })
        .unwrap();
    state
        .handle_host_message(HostToAssistantMessage::BindingUpdated {
            binding_id: "bind-1".into(),
            binding_generation: 4,
            state: BindingStateKind::Invalidated,
            reason: Some("owner_window_closed".into()),
            workspace_display_name: None,
            session_display_name: None,
            mode_capabilities: ModeCapabilities::default(),
        })
        .unwrap();
    assert_eq!(
        state.queue_submit("req-after-close"),
        Err(BridgeErrorCode::StaleGeneration)
    );
}

#[test]
fn binary_proves_zero_second_executor_and_live_bridge_handshake() {
    let bin = env!("CARGO_BIN_EXE_lcode-dive");

    // 1. Offline --self-check confirms zero executor/provider/native-input/updater.
    let self_check = Command::new(bin).arg("--self-check").output().unwrap();
    assert!(self_check.status.success());
    let report: Value = serde_json::from_slice(&self_check.stdout).unwrap();
    assert_eq!(report["hasExecutor"], false);
    assert_eq!(report["hasProviders"], false);
    assert_eq!(report["hasNativeInput"], false);
    assert_eq!(report["hasUpdater"], false);
    assert_eq!(report["offlineReady"], true);

    // 2. Upstream BUADive executor subcommands cannot be revived via hidden flags.
    for forbidden in [
        "run",
        "mcp",
        "connect",
        "providers",
        "uia-dump",
        "gui",
        "arena",
    ] {
        let out = Command::new(bin).arg(forbidden).output().unwrap();
        assert!(
            !out.status.success(),
            "forbidden flag {forbidden} must fail"
        );
    }

    // 3. Live stdio bridge handshake + gap resync + clean shutdown.
    let mut child = Command::new(bin)
        .args(["--bridge-stdio", "--nonce", "nonce-live-1"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();

    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());

    let mut hello_line = String::new();
    stdout.read_line(&mut hello_line).unwrap();
    let hello = parse_assistant_to_host_line(hello_line.trim_end()).unwrap();
    assert!(matches!(
        hello,
        AssistantToHostMessage::Hello { ref nonce, .. } if nonce == "nonce-live-1"
    ));

    let ack = HostToAssistantMessage::HelloAck {
        protocol: BRIDGE_PROTOCOL.into(),
        protocol_version: BRIDGE_VERSION,
        accepted: true,
        error_code: None,
        capabilities: vec![AssistantCapability::Draft, AssistantCapability::Progress],
        binding: Some(BindingSummary {
            binding_id: "bind-live".into(),
            binding_generation: 1,
            mode_capabilities: ModeCapabilities {
                ask: true,
                look: false,
                act: false,
            },
        }),
    };
    writeln!(stdin, "{}", serde_json::to_string(&ack).unwrap()).unwrap();
    // Send progress seq 1 then seq 4 -> child must emit resyncRequest(lastProgressSeq: 1).
    for seq in [1, 4] {
        let progress = HostToAssistantMessage::Progress {
            binding_id: "bind-live".into(),
            binding_generation: 1,
            progress_seq: seq,
            phase: ProgressPhase::Running,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: None,
            target_app_display_name: None,
            active_foreground_execution_id: None,
            cua_turn: None,
            takeover_state: None,
            pending_approval: None,
        };
        writeln!(stdin, "{}", serde_json::to_string(&progress).unwrap()).unwrap();
    }
    stdin.flush().unwrap();

    let mut resync_line = String::new();
    stdout.read_line(&mut resync_line).unwrap();
    let resync = parse_assistant_to_host_line(resync_line.trim_end()).unwrap();
    assert!(matches!(
        resync,
        AssistantToHostMessage::ResyncRequest {
            last_progress_seq: 1,
            ..
        }
    ));

    let shutdown = HostToAssistantMessage::Shutdown {
        reason: ShutdownReason::OwnerClosed,
    };
    writeln!(stdin, "{}", serde_json::to_string(&shutdown).unwrap()).unwrap();
    stdin.flush().unwrap();
    drop(stdin);

    let status = child.wait().unwrap();
    assert!(status.success());
}

#[test]
fn cargo_manifest_and_lockfile_contain_zero_forbidden_executor_crates() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let toml_text = fs::read_to_string(manifest_dir.join("Cargo.toml")).unwrap();
    let lock_text = fs::read_to_string(manifest_dir.join("Cargo.lock")).unwrap_or_default();
    let combined = format!("{toml_text}\n{lock_text}").to_ascii_lowercase();
    for forbidden in [
        "buadive-agent",
        "buadive-providers",
        "buadive-uia",
        "buadive-cursor",
        "buadive-voice",
        "reqwest",
        "ureq",
        "arboard",
        "cpal",
        "\"ort\"",
        "rune-kit",
        "win32_ui_accessibility",
        "win32_ui_input_keyboardandmouse",
        "objc2-screen-capture-kit",
    ] {
        assert!(
            !combined.contains(forbidden),
            "forbidden second-executor dependency detected: {forbidden}"
        );
    }
}

#[test]
fn notch_ui_exposes_voice_settings_when_unconfigured_and_collapsed_cua_takeover() {
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![
                AssistantCapability::Draft,
                AssistantCapability::Progress,
                AssistantCapability::VoiceCapture,
                AssistantCapability::Takeover,
            ],
            binding: Some(BindingSummary {
                binding_id: "bind-ui".into(),
                binding_generation: 1,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: false,
                    act: false,
                },
            }),
        })
        .unwrap();
    state
        .handle_host_message(HostToAssistantMessage::ConfigSummary {
            binding_id: "bind-ui".into(),
            binding_generation: 1,
            config_revision: 1,
            theme: ThemeKind::Light,
            theme_tokens: None,
            locale: LocaleKind::ZhCn,
            model_display_name: Some("fixture-model".into()),
            default_model_display_name: None,
            selected_model: None,
            model_options: None,
            voice_summary: VoiceSummary {
                enabled: false,
                available: false,
                primary_channel_label: None,
                fallback_count: 0,
            },
            computer_use_summary: lcode_dive::protocol::ComputerUseSummary {
                enabled: true,
                helper_compatible: true,
                permissions_ready: true,
            },
            mode_capabilities: ModeCapabilities {
                ask: true,
                look: false,
                act: false,
            },
            assistant_prefs: None,
        })
        .unwrap();

    // Unconfigured voice maps bottom-left button directly to OpenVoiceSettings (1-hop to card).
    let frame_unconfigured = render_notch(&state, true, NotchDetail::Detailed, &[0.0; 12]);
    assert_eq!(
        frame_unconfigured.hit_test(50.0, frame_unconfigured.height as f32 - 26.0),
        NotchHit::OpenVoiceSettings
    );

    // Configured voice maps the same button to Mic dictation.
    state
        .handle_host_message(HostToAssistantMessage::ConfigSummary {
            binding_id: "bind-ui".into(),
            binding_generation: 1,
            config_revision: 2,
            theme: ThemeKind::Dark,
            theme_tokens: None,
            locale: LocaleKind::EnUs,
            model_display_name: Some("fixture-model".into()),
            default_model_display_name: None,
            selected_model: None,
            model_options: None,
            voice_summary: VoiceSummary {
                enabled: true,
                available: true,
                primary_channel_label: Some("X-ASR Local".into()),
                fallback_count: 1,
            },
            computer_use_summary: lcode_dive::protocol::ComputerUseSummary {
                enabled: true,
                helper_compatible: true,
                permissions_ready: true,
            },
            mode_capabilities: ModeCapabilities {
                ask: true,
                look: false,
                act: false,
            },
            assistant_prefs: None,
        })
        .unwrap();
    let frame_ready = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert_eq!(
        frame_ready.hit_test(50.0, frame_ready.height as f32 - 26.0),
        NotchHit::Mic
    );

    // Collapsed notch MUST retain reachable Takeover hit target during an active CUA turn.
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-ui".into(),
            binding_generation: 1,
            progress_seq: 1,
            phase: ProgressPhase::Running,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: Some("Clicking target".into()),
            target_app_display_name: Some("Editor".into()),
            active_foreground_execution_id: Some("exec-1".into()),
            cua_turn: Some(CuaTurnSummary {
                turn_id: "turn-cua-1".into(),
                tool_call_id: "call-1".into(),
            }),
            takeover_state: None,
            pending_approval: None,
        })
        .unwrap();
    let collapsed = render_notch(&state, false, NotchDetail::Compact, &[0.0; 12]);
    assert_eq!(
        collapsed.hit_test(collapsed.width as f32 - 40.0, 20.0),
        NotchHit::Takeover
    );
}

#[test]
fn p2_controlled_actions_require_target_confirmation_refuse_password_and_jump_to_original_approval()
{
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![
                AssistantCapability::Draft,
                AssistantCapability::Progress,
                AssistantCapability::VoiceCapture,
                AssistantCapability::Takeover,
                AssistantCapability::PointerReadOnly,
            ],
            binding: Some(BindingSummary {
                binding_id: "bind-p2".into(),
                binding_generation: 1,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: true,
                    act: true,
                },
            }),
        })
        .unwrap();

    // Look mode refuses submit before explicit target preview & confirmation.
    state.set_draft("解释一下这个按钮");
    state.set_mode(AssistantMode::Look);
    assert_eq!(
        state.queue_submit("req-look-unconfirmed"),
        Err(BridgeErrorCode::ModeNotAllowed)
    );

    // Request preview -> receive protected password field -> confirm MUST fail closed.
    state
        .queue_target_preview_request(
            "req-prev-pwd",
            TargetPreviewMode::Look,
            Some(TargetScope::Pointer),
            None,
        )
        .unwrap();
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::TargetPreviewRequest {
            mode: TargetPreviewMode::Look,
            ..
        })
    ));
    state
        .handle_host_message(HostToAssistantMessage::TargetPreview {
            request_id: "req-prev-pwd".into(),
            binding_id: "bind-p2".into(),
            binding_generation: 1,
            mode: TargetPreviewMode::Look,
            status: TargetPreviewStatus::ProtectedField,
            reason_code: Some("protected_field".into()),
            candidates: vec![],
            selected_target: None,
        })
        .unwrap();
    assert!(!state.confirm_selected_target());
    assert_eq!(
        state.queue_submit("req-look-pwd"),
        Err(BridgeErrorCode::ModeNotAllowed)
    );
    let pwd_frame = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert!(
        !pwd_frame
            .hits
            .iter()
            .any(|h| h.hit == NotchHit::ConfirmTarget),
        "protected field must not expose ConfirmTarget hit region"
    );

    // Receive valid target preview -> explicit confirm -> submit attaches targetRef.refId.
    state
        .handle_host_message(HostToAssistantMessage::TargetPreview {
            request_id: "req-prev-ok".into(),
            binding_id: "bind-p2".into(),
            binding_generation: 1,
            mode: TargetPreviewMode::Look,
            status: TargetPreviewStatus::Ready,
            reason_code: None,
            candidates: vec![TargetCandidate {
                pid: 4321,
                window_id: 12,
                app_display_name: "Notes".into(),
                window_title: "Meeting".into(),
                focused: true,
            }],
            selected_target: Some(SelectedTarget {
                ref_id: "tref-look-1".into(),
                pid: 4321,
                window_id: 12,
                app_display_name: "Notes".into(),
                window_title: "Meeting".into(),
                scope: TargetScope::Pointer,
                scope_summary: "Notes · 指针下控件".into(),
                data_sent_to_model_summary: "仅发送只读角色与名称，不截整屏".into(),
                protected_field: false,
                expires_at_ms: 9_999_999,
            }),
        })
        .unwrap();
    let ready_frame = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert!(ready_frame
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::ConfirmTarget));
    assert!(state.confirm_selected_target());
    state.queue_submit("req-look-ok").unwrap();
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::Submit {
            mode: AssistantMode::Look,
            target_ref: Some(ref t),
            ..
        }) if t.ref_id == "tref-look-1"
    ));

    // Switching mode clears any prior confirmation (never widens/reuses).
    state.set_mode(AssistantMode::Act);
    assert!(!state.target_confirmed);
    assert!(state.selected_target.is_none());

    // Pending approval renders ONLY OpenApproval jump button (zero local approve bypass).
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-p2".into(),
            binding_generation: 1,
            progress_seq: 1,
            phase: ProgressPhase::WaitingApproval,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: Some("Type into Remark field".into()),
            target_app_display_name: Some("Notes".into()),
            active_foreground_execution_id: Some("exec-1".into()),
            cua_turn: None,
            takeover_state: None,
            pending_approval: Some(PendingApprovalSummary {
                interaction_id: "int-5".into(),
                summary: "Type into Remark field".into(),
                scope_display_name: "ComputerUse".into(),
                allow_once_option_id: Some("allow_once".into()),
                deny_option_id: Some("deny".into()),
            }),
        })
        .unwrap();
    let approval_frame = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert!(approval_frame
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::OpenApproval));

    // ShortcutAction::ToggleDictation records action without auto-submitting.
    state
        .handle_host_message(HostToAssistantMessage::ShortcutAction {
            binding_id: "bind-p2".into(),
            binding_generation: 1,
            action: ShortcutActionKind::ToggleDictation,
            trigger_mode: Some(DictationTriggerMode::ClickToToggle),
        })
        .unwrap();
    assert_eq!(
        state.pending_shortcut_action,
        Some((
            ShortcutActionKind::ToggleDictation,
            Some(DictationTriggerMode::ClickToToggle)
        ))
    );
    assert!(state.drain_next_outbound().is_none());
}

#[test]
fn p3_bounds_commit_and_display_removed_recovery_roundtrip() {
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![AssistantCapability::Draft, AssistantCapability::Progress],
            binding: Some(BindingSummary {
                binding_id: "bind-p3".into(),
                binding_generation: 2,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: false,
                    act: false,
                },
            }),
        })
        .unwrap();

    // Negative secondary monitor coordinates round-trip cleanly on drag end.
    state.queue_bounds_committed(-1200, 80, 468, 196).unwrap();
    let committed = state.drain_next_outbound().expect("boundsCommitted queued");
    let line = serde_json::to_string(&committed).unwrap();
    let parsed = parse_assistant_to_host_line(&line).unwrap();
    assert!(matches!(
        parsed,
        AssistantToHostMessage::BoundsCommitted {
            x: -1200,
            y: 80,
            width: 468,
            height: 196,
            ..
        }
    ));

    // Out-of-range coordinates fail closed before emitting.
    assert_eq!(
        state.queue_bounds_committed(50_000, 0, 468, 196),
        Err(BridgeErrorCode::InvalidFrame)
    );

    // Stale generation boundsUpdated is ignored; active generation updates pending bounds.
    state
        .handle_host_message(HostToAssistantMessage::BoundsUpdated {
            binding_id: "bind-p3".into(),
            binding_generation: 1,
            x: 10,
            y: 10,
            reason: BoundsUpdateReason::DisplayRemoved,
        })
        .unwrap();
    assert_eq!(state.pending_bounds_update, None);

    state
        .handle_host_message(HostToAssistantMessage::BoundsUpdated {
            binding_id: "bind-p3".into(),
            binding_generation: 2,
            x: 420,
            y: 12,
            reason: BoundsUpdateReason::DisplayRemoved,
        })
        .unwrap();
    assert_eq!(state.pending_bounds_update, Some((420, 12)));
}

#[test]
fn dynamic_island_three_states_preserve_draft_on_reject_and_explain_disabled_modes() {
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![AssistantCapability::Draft, AssistantCapability::Progress],
            binding: Some(BindingSummary {
                binding_id: "bind-island".into(),
                binding_generation: 1,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: false,
                    act: false,
                },
            }),
        })
        .unwrap();

    // Idle pill has compact dimensions, soft shadow padding, and no native input overlay.
    let (iw, ih) = target_logical_size(&state, IslandMode::Idle, NotchDetail::Compact, false);
    let mut motion = IslandMotion::new(iw, ih);
    let idle_frame = render_island(
        &state,
        IslandMode::Idle,
        &motion,
        NotchDetail::Compact,
        &[0.0; 12],
        NotchHit::None,
        1.5,
        true,
    );
    assert!(idle_frame.shadow_pad_px > 0);
    assert!(idle_frame.input_rect.is_none());

    // Spring transitions smoothly toward Expanded dimensions and exposes native IME input rect.
    let (ew, eh) = target_logical_size(&state, IslandMode::Expanded, NotchDetail::Compact, false);
    for _ in 0..120 {
        if motion.advance(ew, eh, false, false, 1.0 / 60.0) {
            break;
        }
    }
    assert!((motion.width.value - ew).abs() < 1.0);
    let exp_frame = render_island(
        &state,
        IslandMode::Expanded,
        &motion,
        NotchDetail::Compact,
        &[0.0; 12],
        NotchHit::None,
        1.5,
        true,
    );
    assert!(exp_frame.input_rect.is_some());
    // 新版展开面板已移除冗余的「智能 / 问 / 看 / 做」四段模式切换胶囊，直接输入或语音。
    assert!(!exp_frame.hits.iter().any(|h| matches!(
        h.hit,
        NotchHit::ModeAuto
            | NotchHit::ModeAsk
            | NotchHit::ModeLook
            | NotchHit::ModeLookDisabled
            | NotchHit::ModeAct
            | NotchHit::ModeActDisabled
    )));

    // Clicking disabled Act mode explains the exact reason and surfaces 1-click CUA settings link.
    state.explain_mode_unavailable(AssistantMode::Act);
    assert!(state.last_status_notice.is_some());
    let (nw, nh) = target_logical_size(&state, IslandMode::Expanded, NotchDetail::Compact, false);
    for _ in 0..120 {
        if motion.advance(nw, nh, false, false, 1.0 / 60.0) {
            break;
        }
    }
    let notice_frame = render_island(
        &state,
        IslandMode::Expanded,
        &motion,
        NotchDetail::Compact,
        &[0.0; 12],
        NotchHit::None,
        1.0,
        true,
    );
    assert!(notice_frame
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::OpenComputerUseSettings));

    // Rejected submit preserves draft text and displays reason; Accepted submit clears & requests collapse.
    state.set_draft("帮我打开日历");
    for (reason, hint) in [
        ("pointer_unavailable", "搜索框"),
        ("no_target_window", "应用名"),
        ("ambiguous_target_window", "多个窗口"),
        ("window-list-failed", "读取窗口"),
        ("mode_not_allowed", "电脑控制"),
        ("stale_generation", "未执行"),
    ] {
        state.queue_submit(reason).unwrap();
        state
            .handle_host_message(HostToAssistantMessage::SubmitAck {
                request_id: reason.into(),
                binding_id: "bind-island".into(),
                binding_generation: 1,
                status: SubmitAckStatus::Rejected,
                reason_code: Some(reason.into()),
                command_id: None,
            })
            .unwrap();
        let notice = state.last_status_notice.as_deref().unwrap();
        assert!(notice.contains(hint), "{notice}");
        assert_eq!(state.draft_text, "帮我打开日历");
    }
    state.queue_submit("req-rej-1").unwrap();
    state
        .handle_host_message(HostToAssistantMessage::SubmitAck {
            request_id: "req-rej-1".into(),
            binding_id: "bind-island".into(),
            binding_generation: 1,
            status: SubmitAckStatus::Rejected,
            reason_code: Some("session_busy".into()),
            command_id: None,
        })
        .unwrap();
    assert_eq!(state.draft_text, "帮我打开日历");
    assert!(!state.should_collapse_after_submit);
    assert!(state
        .last_status_notice
        .as_deref()
        .unwrap_or("")
        .contains("session_busy"));

    state.queue_submit("req-ok-2").unwrap();
    state
        .handle_host_message(HostToAssistantMessage::SubmitAck {
            request_id: "req-ok-2".into(),
            binding_id: "bind-island".into(),
            binding_generation: 1,
            status: SubmitAckStatus::Accepted,
            reason_code: None,
            command_id: Some("cmd-2".into()),
        })
        .unwrap();
    assert_eq!(state.draft_text, "");
    assert!(state.should_collapse_after_submit);
}

#[test]
fn v2_phase1_vad_voice_reflex_auto_mode_and_inline_approval_capsule() {
    // 1. Local VAD detects speech onset and ends recording after ~1.1s trailing silence.
    let mut vad = SpeechEndpointDetector::new();
    for _ in 0..3 {
        assert_eq!(vad.observe(0.01), VadDecision::Continue);
    }
    assert!(!vad.speech_detected());
    assert_eq!(vad.observe(0.45), VadDecision::Continue);
    assert_eq!(vad.observe(0.48), VadDecision::Continue);
    assert!(vad.speech_detected());
    let mut ended = false;
    for _ in 0..12 {
        if vad.observe(0.01) == VadDecision::SpeechEnded {
            ended = true;
            break;
        }
    }
    assert!(
        ended,
        "VAD must stop after trailing silence once speech occurred"
    );

    // 2. Local voice reflexes intercept stop/cancel and approval confirm/deny cleanly.
    assert_eq!(
        classify_local_voice_reflex("停止！", true, false),
        Some(LocalVoiceReflex::StopOrTakeover)
    );
    assert_eq!(
        classify_local_voice_reflex("确认", false, true),
        Some(LocalVoiceReflex::ResolveApproval(
            ApprovalDecision::AllowOnce
        ))
    );
    assert_eq!(
        classify_local_voice_reflex("不要", false, true),
        Some(LocalVoiceReflex::ResolveApproval(ApprovalDecision::Deny))
    );

    // 3. Smooth Auto mode + auto-submit + inline approval capsule in Compact mode.
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: vec![AssistantCapability::Draft, AssistantCapability::Progress],
            binding: Some(BindingSummary {
                binding_id: "bind-v2".into(),
                binding_generation: 1,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: true,
                    act: true,
                },
            }),
        })
        .unwrap();
    state
        .handle_host_message(HostToAssistantMessage::ConfigSummary {
            binding_id: "bind-v2".into(),
            binding_generation: 1,
            config_revision: 1,
            theme: ThemeKind::Dark,
            theme_tokens: None,
            locale: LocaleKind::ZhCn,
            model_display_name: Some("test-model".into()),
            default_model_display_name: None,
            selected_model: None,
            model_options: None,
            voice_summary: VoiceSummary {
                enabled: true,
                available: true,
                primary_channel_label: Some("X-ASR".into()),
                fallback_count: 0,
            },
            computer_use_summary: lcode_dive::protocol::ComputerUseSummary {
                enabled: true,
                helper_compatible: true,
                permissions_ready: true,
            },
            mode_capabilities: ModeCapabilities {
                ask: true,
                look: true,
                act: true,
            },
            assistant_prefs: Some(AssistantPrefsSummary {
                voice_auto_submit: true,
                smooth_action_mode: true,
                vad_silence_auto_stop: true,
                overlay_enabled: true,
            }),
        })
        .unwrap();
    assert_eq!(state.selected_mode, AssistantMode::Auto);

    state.queue_dictation_start("start-2", "att-1").unwrap();
    state.drain_next_outbound();
    // Finalized dictation sets pending_auto_submit and submits with autoResolveTarget + pointerRequested.
    state
        .handle_host_message(HostToAssistantMessage::DictationEvent {
            binding_id: "bind-v2".into(),
            binding_generation: 1,
            attempt_id: "att-1".into(),
            channel_generation: 1,
            event_seq: 1,
            kind: DictationEventKind::Final,
            text: Some("这是什么按钮".into()),
            channel_label: None,
            reason_code: None,
        })
        .unwrap();
    assert!(state.pending_auto_submit);
    state.queue_voice_submit("req-auto-v2").unwrap();
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::Submit {
            mode: AssistantMode::Auto,
            auto_resolve_target: Some(true),
            pointer_requested: Some(true),
            ..
        })
    ));

    // Pending approval exposes inline ApproveOnce + DenyApproval right inside Compact capsule.
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-v2".into(),
            binding_generation: 1,
            progress_seq: 1,
            phase: ProgressPhase::WaitingApproval,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            step_summary: Some("清空回收站？".into()),
            target_app_display_name: Some("Explorer".into()),
            active_foreground_execution_id: Some("exec-9".into()),
            cua_turn: None,
            takeover_state: None,
            pending_approval: Some(PendingApprovalSummary {
                interaction_id: "int-v2-1".into(),
                summary: "清空回收站？".into(),
                scope_display_name: "ComputerUse".into(),
                allow_once_option_id: Some("opt-allow".into()),
                deny_option_id: Some("opt-deny".into()),
            }),
        })
        .unwrap();
    let compact = render_notch(&state, false, NotchDetail::Compact, &[0.0; 12]);
    assert!(compact.hits.iter().any(|h| h.hit == NotchHit::ApproveOnce));
    assert!(compact.hits.iter().any(|h| h.hit == NotchHit::DenyApproval));

    state
        .queue_resolve_approval("req-resolve-1", ApprovalDecision::AllowOnce)
        .unwrap();
    assert!(matches!(
        state.drain_next_outbound(),
        Some(AssistantToHostMessage::ResolveApproval {
            ref interaction_id,
            decision: ApprovalDecision::AllowOnce,
            ref option_id,
            ..
        }) if interaction_id == "int-v2-1" && option_id.as_deref() == Some("opt-allow")
    ));
}

#[test]
fn v2_phase2_click_through_overlay_renders_virtual_cursor_ripples_boxes_arrows_and_expires() {
    let mut overlay = OverlayState::new();
    assert!(overlay.is_empty());

    overlay.apply_event(
        OverlayEventPayload::ClickRipple {
            x: 240,
            y: 160,
            button: Some("left".into()),
            label: Some("点击保存".into()),
        },
        100,
    );
    overlay.apply_event(
        OverlayEventPayload::HighlightBox {
            id: "box-1".into(),
            x: 120,
            y: 80,
            width: 180,
            height: 48,
            label: Some("在这里输入".into()),
            style: OverlayBoxStyle::Teach,
            ttl_ms: Some(1_000),
        },
        100,
    );
    overlay.apply_event(
        OverlayEventPayload::ArrowHint {
            id: "arrow-1".into(),
            from_x: 60,
            from_y: 60,
            to_x: 120,
            to_y: 100,
            label: Some("第 1 步".into()),
            ttl_ms: Some(1_000),
        },
        100,
    );

    assert!(overlay.tick(1.0 / 60.0, 200));
    let frame = overlay.render(0, 0, 640, 480, 1.0, 200);
    assert!(frame.texts.len() >= 3);
    assert!(frame.pixmap.data().iter().any(|&b| b > 0));

    // Explicit clear by ID removes only that annotation; full expiration returns to idle empty state.
    overlay.apply_event(
        OverlayEventPayload::Clear {
            id: Some("arrow-1".into()),
        },
        300,
    );
    assert!(overlay.tick(1.0 / 60.0, 350));
    assert!(!overlay.tick(1.0 / 60.0, 5_000));
    assert!(overlay.is_empty());
}

#[test]
fn inline_model_picker_hit_targets_and_select_model_protocol_roundtrip() {
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: state.capabilities.clone(),
            binding: Some(BindingSummary {
                binding_id: "bind-model".into(),
                binding_generation: 1,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: true,
                    act: true,
                },
            }),
        })
        .unwrap();
    state
        .handle_host_message(HostToAssistantMessage::ConfigSummary {
            binding_id: "bind-model".into(),
            binding_generation: 1,
            config_revision: 1,
            theme: ThemeKind::Light,
            theme_tokens: None,
            locale: LocaleKind::ZhCn,
            model_display_name: None,
            default_model_display_name: Some("GPT-5".into()),
            selected_model: None,
            model_options: Some(vec![
                lcode_dive::protocol::ModelOption {
                    provider_id: "openai".into(),
                    model_id: "gpt-5".into(),
                    label: "GPT-5".into(),
                    provider_name: "OpenAI".into(),
                    supports_vision_input: true,
                },
                lcode_dive::protocol::ModelOption {
                    provider_id: "anthropic".into(),
                    model_id: "claude-sonnet-4".into(),
                    label: "Claude Sonnet 4".into(),
                    provider_name: "Anthropic".into(),
                    supports_vision_input: false,
                },
            ]),
            voice_summary: VoiceSummary {
                enabled: true,
                available: true,
                primary_channel_label: None,
                fallback_count: 0,
            },
            computer_use_summary: lcode_dive::protocol::ComputerUseSummary {
                enabled: true,
                helper_compatible: true,
                permissions_ready: true,
            },
            mode_capabilities: ModeCapabilities {
                ask: true,
                look: true,
                act: true,
            },
            assistant_prefs: None,
        })
        .unwrap();

    let closed = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    let chip = closed
        .hits
        .iter()
        .find(|h| h.hit == NotchHit::ToggleModelPicker)
        .expect("model chip hit target present");
    assert_eq!(
        closed.hit_test(
            chip.rect.x + chip.rect.w * 0.5,
            chip.rect.y + chip.rect.h * 0.5
        ),
        NotchHit::ToggleModelPicker
    );
    if let Some(ir) = closed.input_rect {
        assert!(
            chip.rect.y >= ir.y + ir.h,
            "model chip must not overlap input_rect"
        );
    }

    state.toggle_model_picker();
    let opened = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert!(opened.height > closed.height);
    assert!(opened
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::SelectModelDefault));
    assert!(opened
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::SelectModelItem(0)));
    assert!(opened
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::SelectModelItem(1)));
    assert!(opened
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::OpenModelSettings));

    state
        .queue_select_model(
            "sel-1",
            Some(lcode_dive::protocol::ModelSelectionRef {
                provider_id: "anthropic".into(),
                model_id: "claude-sonnet-4".into(),
            }),
        )
        .unwrap();
    assert!(!state.model_picker_open);
    assert_eq!(state.model_display_name.as_deref(), Some("Claude Sonnet 4"));
    let outbound = state
        .drain_next_outbound()
        .expect("selectModel frame queued");
    let raw = serde_json::to_string(&outbound).unwrap();
    let parsed = parse_assistant_to_host_line(&raw).unwrap();
    assert_eq!(parsed, outbound);
}

#[test]
fn expanded_reply_wraps_multiline_and_supports_scrolling_and_expand_toggle() {
    let mut state = MinimalShellState::new();
    state
        .handle_host_message(HostToAssistantMessage::HelloAck {
            protocol: BRIDGE_PROTOCOL.into(),
            protocol_version: BRIDGE_VERSION,
            accepted: true,
            error_code: None,
            capabilities: state.capabilities.clone(),
            binding: Some(BindingSummary {
                binding_id: "bind-reply".into(),
                binding_generation: 1,
                mode_capabilities: ModeCapabilities {
                    ask: true,
                    look: true,
                    act: true,
                },
            }),
        })
        .unwrap();
    let long_reply = (1..=14)
        .map(|i| format!("第 {i} 条结果：Chrome 标签页状态已核查完毕"))
        .collect::<Vec<_>>()
        .join("\n");
    state
        .handle_host_message(HostToAssistantMessage::Progress {
            binding_id: "bind-reply".into(),
            binding_generation: 1,
            progress_seq: 1,
            phase: ProgressPhase::Completed,
            step_summary: None,
            plan_summary: Some("排查并关闭标签页".into()),
            tool_summary: Some("mcp__node_repl__js ✓".into()),
            reply_summary: Some("第 1 条结果".into()),
            reply_full: Some(long_reply),
            target_app_display_name: None,
            active_foreground_execution_id: None,
            cua_turn: None,
            takeover_state: None,
            pending_approval: None,
        })
        .unwrap();

    let collapsed = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    let input_collapsed = collapsed.input_rect.expect("input rect present");
    assert!(collapsed
        .texts
        .iter()
        .any(|t| t.text.contains("第 1 条结果")));
    assert!(collapsed
        .texts
        .iter()
        .any(|t| t.text.contains("第 8 条结果")));
    assert!(!collapsed
        .texts
        .iter()
        .any(|t| t.text.contains("第 14 条结果")));
    assert!(collapsed
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::ReplyScrollDown));
    assert!(collapsed
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::ToggleReplyExpand));
    assert!(collapsed
        .texts
        .iter()
        .filter(|t| t.text.contains("条结果"))
        .all(|t| t.rect.y + t.rect.h <= input_collapsed.y));

    let (total, visible) = lcode_dive::notch_ui::reply_scroll_bounds(&state);
    assert!(total >= 14);
    assert_eq!(visible, 8);
    state.scroll_reply(6, total, visible);
    let scrolled = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert!(scrolled
        .texts
        .iter()
        .any(|t| t.text.contains("第 14 条结果")));
    assert!(scrolled
        .hits
        .iter()
        .any(|h| h.hit == NotchHit::ReplyScrollUp));

    state.toggle_reply_expanded();
    let expanded = render_notch(&state, true, NotchDetail::Compact, &[0.0; 12]);
    assert!(expanded.height > collapsed.height);
    assert!(expanded
        .texts
        .iter()
        .any(|t| t.text.contains("第 1 条结果")));
    assert!(expanded
        .texts
        .iter()
        .any(|t| t.text.contains("第 14 条结果")));
}
