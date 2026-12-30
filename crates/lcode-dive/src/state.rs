use std::collections::{HashSet, VecDeque};

use crate::protocol::{
    is_priority_control, AssistantCapability, AssistantMode, AssistantToHostMessage,
    BindingStateKind, BindingSummary, BridgeErrorCode, ControlAckStatus, CuaTurnSummary,
    DictationEventKind, HostToAssistantMessage, LocaleKind, ModeCapabilities, NavDestination,
    ProgressPhase, SubmitAckStatus, TakeoverPhase, TakeoverProjection, ThemeKind, VoiceSummary,
    BRIDGE_PROTOCOL, BRIDGE_VERSION,
};

const MAX_OUTBOUND_AUDIO_QUEUE: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveDictationState {
    pub attempt_id: String,
    pub channel_generation: u64,
    pub last_event_seq: Option<u64>,
    pub interim_preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MinimalShellState {
    pub handshake_accepted: bool,
    pub capabilities: Vec<AssistantCapability>,
    pub binding: Option<BindingSummary>,
    pub binding_active: bool,
    pub workspace_display_name: Option<String>,
    pub session_display_name: Option<String>,
    pub model_display_name: Option<String>,
    pub step_summary: Option<String>,
    pub voice_summary: Option<VoiceSummary>,
    pub theme: ThemeKind,
    pub locale: LocaleKind,
    pub last_dictation_error: Option<String>,
    pub last_progress_seq: u64,
    pub phase: ProgressPhase,
    pub active_foreground_execution_id: Option<String>,
    pub cua_turn: Option<CuaTurnSummary>,
    pub takeover_state: Option<TakeoverProjection>,
    pub draft_text: String,
    pub draft_version: u64,
    pub selected_mode: AssistantMode,
    pub pending_submit_request_id: Option<String>,
    pub last_submit_status: Option<SubmitAckStatus>,
    pub active_dictation: Option<ActiveDictationState>,
    seen_request_ids: HashSet<String>,
    outbound_priority: VecDeque<AssistantToHostMessage>,
    outbound_normal: VecDeque<AssistantToHostMessage>,
    outbound_audio: VecDeque<AssistantToHostMessage>,
}

impl Default for MinimalShellState {
    fn default() -> Self {
        Self::new()
    }
}

impl MinimalShellState {
    pub fn new() -> Self {
        Self {
            handshake_accepted: false,
            capabilities: vec![
                AssistantCapability::Draft,
                AssistantCapability::Progress,
                AssistantCapability::VoiceCapture,
                AssistantCapability::Takeover,
            ],
            binding: None,
            binding_active: false,
            workspace_display_name: None,
            session_display_name: None,
            model_display_name: None,
            step_summary: None,
            voice_summary: None,
            theme: ThemeKind::Dark,
            locale: LocaleKind::ZhCn,
            last_dictation_error: None,
            last_progress_seq: 0,
            phase: ProgressPhase::Idle,
            active_foreground_execution_id: None,
            cua_turn: None,
            takeover_state: None,
            draft_text: String::new(),
            draft_version: 0,
            selected_mode: AssistantMode::Ask,
            pending_submit_request_id: None,
            last_submit_status: None,
            active_dictation: None,
            seen_request_ids: HashSet::new(),
            outbound_priority: VecDeque::new(),
            outbound_normal: VecDeque::new(),
            outbound_audio: VecDeque::new(),
        }
    }

    pub fn build_hello(&self, pid: u32, nonce: impl Into<String>) -> AssistantToHostMessage {
        AssistantToHostMessage::Hello {
            protocol: BRIDGE_PROTOCOL.to_string(),
            protocol_version: BRIDGE_VERSION,
            assistant_version: env!("CARGO_PKG_VERSION").to_string(),
            pid,
            nonce: nonce.into(),
            capabilities: self.capabilities.clone(),
        }
    }

    pub fn is_zh(&self) -> bool {
        self.locale == LocaleKind::ZhCn
    }

    pub fn set_draft(&mut self, text: impl Into<String>) {
        self.draft_text = text.into();
        self.draft_version += 1;
    }

    pub fn append_draft_char(&mut self, ch: char) {
        self.draft_text.push(ch);
        self.draft_version += 1;
    }

    pub fn pop_draft_char(&mut self) {
        if self.draft_text.pop().is_some() {
            self.draft_version += 1;
        }
    }

    pub fn queue_stop(
        &mut self,
        request_id: impl Into<String>,
        expected_foreground_execution_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        self.enqueue_outbound(AssistantToHostMessage::Stop {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            expected_foreground_execution_id: expected_foreground_execution_id.into(),
        })
    }

    pub fn queue_navigate(
        &mut self,
        request_id: impl Into<String>,
        destination: NavDestination,
    ) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        self.enqueue_outbound(AssistantToHostMessage::Navigate {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            destination,
        })
    }

    pub fn queue_dictation_start(
        &mut self,
        request_id: impl Into<String>,
        attempt_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        let attempt_id = attempt_id.into();
        let target_key = format!("assistant:{}:{}", binding.binding_id, self.draft_version);
        self.last_dictation_error = None;
        self.active_dictation = Some(ActiveDictationState {
            attempt_id: attempt_id.clone(),
            channel_generation: 0,
            last_event_seq: None,
            interim_preview: String::new(),
        });
        self.enqueue_outbound(AssistantToHostMessage::DictationStart {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            attempt_id,
            target_key,
        })
    }

    pub fn queue_dictation_audio(
        &mut self,
        attempt_id: impl Into<String>,
        seq: u32,
        pcm_base64: String,
    ) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        self.enqueue_outbound(AssistantToHostMessage::DictationAudio {
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            attempt_id: attempt_id.into(),
            seq,
            pcm_base64,
        })
    }

    pub fn queue_dictation_finish(
        &mut self,
        request_id: impl Into<String>,
        attempt_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        self.enqueue_outbound(AssistantToHostMessage::DictationFinish {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            attempt_id: attempt_id.into(),
        })
    }

    pub fn queue_dictation_cancel(
        &mut self,
        request_id: impl Into<String>,
        attempt_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        self.active_dictation = None;
        self.outbound_audio.clear();
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        self.enqueue_outbound(AssistantToHostMessage::DictationCancel {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            attempt_id: attempt_id.into(),
        })
    }

    pub fn set_mode(&mut self, mode: AssistantMode) {
        self.selected_mode = mode;
    }

    pub fn enqueue_outbound(&mut self, msg: AssistantToHostMessage) -> Result<(), BridgeErrorCode> {
        if is_priority_control(&msg) {
            self.outbound_priority.push_back(msg);
            return Ok(());
        }
        if matches!(msg, AssistantToHostMessage::DictationAudio { .. }) {
            if self.outbound_audio.len() >= MAX_OUTBOUND_AUDIO_QUEUE {
                return Err(BridgeErrorCode::AudioLimitExceeded);
            }
            self.outbound_audio.push_back(msg);
            return Ok(());
        }
        self.outbound_normal.push_back(msg);
        Ok(())
    }

    /// 控制消息（stop / takeOverComputerUse / dictationCancel）永远优先于普通消息和音频帧。
    pub fn drain_next_outbound(&mut self) -> Option<AssistantToHostMessage> {
        self.outbound_priority
            .pop_front()
            .or_else(|| self.outbound_normal.pop_front())
            .or_else(|| self.outbound_audio.pop_front())
    }

    pub fn queue_submit(&mut self, request_id: impl Into<String>) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        if !binding.mode_capabilities.allows(self.selected_mode) {
            return Err(BridgeErrorCode::ModeNotAllowed);
        }
        let req_id = request_id.into();
        if !self.seen_request_ids.insert(req_id.clone()) {
            return Err(BridgeErrorCode::DuplicateRequest);
        }
        let text = self.draft_text.trim().to_string();
        if text.is_empty() {
            return Err(BridgeErrorCode::InvalidFrame);
        }
        self.pending_submit_request_id = Some(req_id.clone());
        self.enqueue_outbound(AssistantToHostMessage::Submit {
            request_id: req_id,
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            draft_version: self.draft_version,
            text,
            mode: self.selected_mode,
            target_ref: None,
        })
    }

    pub fn queue_takeover(
        &mut self,
        request_id: impl Into<String>,
        expected_turn_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        let req_id = request_id.into();
        self.enqueue_outbound(AssistantToHostMessage::TakeOverComputerUse {
            request_id: req_id,
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            expected_turn_id: expected_turn_id.into(),
        })
    }

    pub fn handle_host_message(
        &mut self,
        msg: HostToAssistantMessage,
    ) -> Result<bool, BridgeErrorCode> {
        match msg {
            HostToAssistantMessage::HelloAck {
                protocol,
                protocol_version,
                accepted,
                capabilities,
                binding,
                ..
            } => {
                if protocol != BRIDGE_PROTOCOL || protocol_version != BRIDGE_VERSION {
                    return Err(BridgeErrorCode::UnsupportedVersion);
                }
                self.handshake_accepted = accepted;
                if accepted {
                    self.capabilities = capabilities;
                    self.binding_active = binding.is_some();
                    self.binding = binding;
                    self.last_progress_seq = 0;
                    self.seen_request_ids.clear();
                } else {
                    self.binding = None;
                    self.binding_active = false;
                }
                Ok(false)
            }
            HostToAssistantMessage::Shutdown { .. } => {
                self.on_disconnect();
                Ok(true)
            }
            HostToAssistantMessage::Error { .. } => Ok(false),
            other => {
                if !self.handshake_accepted {
                    return Err(BridgeErrorCode::HandshakeRequired);
                }
                self.handle_authenticated_host_message(other);
                Ok(false)
            }
        }
    }

    fn matches_active_binding(&self, binding_id: &str, binding_generation: u64) -> bool {
        self.binding.as_ref().is_some_and(|b| {
            self.binding_active
                && b.binding_id == binding_id
                && b.binding_generation == binding_generation
        })
    }

    fn is_stale_generation(&self, binding_generation: u64) -> bool {
        self.binding
            .as_ref()
            .is_some_and(|b| binding_generation < b.binding_generation)
    }

    fn handle_authenticated_host_message(&mut self, msg: HostToAssistantMessage) {
        match msg {
            HostToAssistantMessage::BindingUpdated {
                binding_id,
                binding_generation,
                state,
                workspace_display_name,
                session_display_name,
                mode_capabilities,
                ..
            } => {
                if self.is_stale_generation(binding_generation) {
                    return;
                }
                match state {
                    BindingStateKind::Bound => {
                        self.binding = Some(BindingSummary {
                            binding_id,
                            binding_generation,
                            mode_capabilities,
                        });
                        self.workspace_display_name = workspace_display_name;
                        self.session_display_name = session_display_name;
                        self.binding_active = true;
                        self.last_progress_seq = 0;
                        self.seen_request_ids.clear();
                    }
                    BindingStateKind::Invalidated => {
                        self.binding = Some(BindingSummary {
                            binding_id,
                            binding_generation,
                            mode_capabilities: ModeCapabilities::default(),
                        });
                        self.binding_active = false;
                        self.active_dictation = None;
                        self.outbound_audio.clear();
                        if self.pending_submit_request_id.take().is_some() {
                            self.last_submit_status = Some(SubmitAckStatus::Unknown);
                        }
                        self.phase = ProgressPhase::Disconnected;
                    }
                }
            }
            HostToAssistantMessage::ConfigSummary {
                binding_id,
                binding_generation,
                theme,
                locale,
                model_display_name,
                voice_summary,
                mode_capabilities,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                self.theme = theme;
                self.locale = locale;
                self.model_display_name = model_display_name;
                self.voice_summary = Some(voice_summary);
                if let Some(binding) = self.binding.as_mut() {
                    binding.mode_capabilities = mode_capabilities;
                }
            }
            HostToAssistantMessage::Progress {
                binding_id,
                binding_generation,
                progress_seq,
                phase,
                step_summary,
                active_foreground_execution_id,
                cua_turn,
                takeover_state,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                if progress_seq <= self.last_progress_seq {
                    return;
                }
                if self.last_progress_seq > 0 && progress_seq > self.last_progress_seq + 1 {
                    let _ = self.enqueue_outbound(AssistantToHostMessage::ResyncRequest {
                        binding_id: binding_id.clone(),
                        binding_generation,
                        last_progress_seq: self.last_progress_seq,
                    });
                }
                self.last_progress_seq = progress_seq;
                self.phase = phase;
                self.step_summary = step_summary;
                self.active_foreground_execution_id = active_foreground_execution_id;
                let previous_turn_id = self.cua_turn.as_ref().map(|t| t.turn_id.clone());
                self.cua_turn = cua_turn.clone();
                if let (Some(prev), Some(next)) = (&previous_turn_id, &cua_turn) {
                    if prev != &next.turn_id {
                        self.takeover_state = None;
                    }
                }
                if let Some(incoming) = takeover_state {
                    let active_turn_matches = self
                        .cua_turn
                        .as_ref()
                        .is_none_or(|active| active.turn_id == incoming.turn_id);
                    let monotonic = self
                        .takeover_state
                        .as_ref()
                        .is_none_or(|prev| {
                            prev.turn_id != incoming.turn_id || incoming.seq >= prev.seq
                        });
                    if active_turn_matches && monotonic {
                        self.takeover_state = Some(incoming);
                    }
                }
            }
            HostToAssistantMessage::SubmitAck {
                request_id,
                binding_id,
                binding_generation,
                status,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                if self.pending_submit_request_id.as_deref() == Some(request_id.as_str()) {
                    self.pending_submit_request_id = None;
                    self.last_submit_status = Some(status);
                }
            }
            HostToAssistantMessage::DictationEvent {
                binding_id,
                binding_generation,
                attempt_id,
                channel_generation,
                event_seq,
                kind,
                text,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                let dict = self.active_dictation.get_or_insert_with(|| ActiveDictationState {
                    attempt_id: attempt_id.clone(),
                    channel_generation,
                    last_event_seq: None,
                    interim_preview: String::new(),
                });
                if dict.attempt_id != attempt_id || channel_generation < dict.channel_generation {
                    return;
                }
                if channel_generation > dict.channel_generation {
                    dict.channel_generation = channel_generation;
                    dict.last_event_seq = None;
                    dict.interim_preview.clear();
                }
                if dict.last_event_seq.is_some_and(|last| event_seq <= last) {
                    return;
                }
                dict.last_event_seq = Some(event_seq);
                match kind {
                    DictationEventKind::Ready => {}
                    DictationEventKind::Fallback => {
                        dict.interim_preview.clear();
                    }
                    DictationEventKind::Interim => {
                        dict.interim_preview = text.unwrap_or_default();
                    }
                    DictationEventKind::Final => {
                        // 听写定稿只进入本地草稿，绝不自动提交或向焦点窗口模拟键入。
                        if let Some(final_text) = text {
                            if !final_text.is_empty() {
                                self.draft_text.push_str(&final_text);
                                self.draft_version += 1;
                            }
                        }
                        self.active_dictation = None;
                    }
                    DictationEventKind::Error | DictationEventKind::Busy => {
                        self.last_dictation_error = Some(if kind == DictationEventKind::Busy {
                            if self.is_zh() {
                                "麦克风正被其他窗口占用".into()
                            } else {
                                "Microphone is busy in another window".into()
                            }
                        } else if self.is_zh() {
                            "语音听写中断，请检查语音配置".into()
                        } else {
                            "Dictation interrupted; check voice settings".into()
                        });
                        self.active_dictation = None;
                        self.outbound_audio.clear();
                    }
                }
            }
            HostToAssistantMessage::ControlAck {
                binding_id,
                binding_generation,
                status,
                turn_id,
                reason_code,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                if let Some(turn_id) = turn_id {
                    let matches_active = self
                        .cua_turn
                        .as_ref()
                        .is_none_or(|active| active.turn_id == turn_id);
                    if matches_active {
                        let next_phase = match status {
                            ControlAckStatus::Accepted | ControlAckStatus::Duplicate => {
                                Some(TakeoverPhase::Released)
                            }
                            ControlAckStatus::Unconfirmed => Some(TakeoverPhase::Unknown),
                            ControlAckStatus::Rejected | ControlAckStatus::Stale => None,
                        };
                        if let Some(next_state) = next_phase {
                            let next_seq = self
                                .takeover_state
                                .as_ref()
                                .map_or(1, |prev| prev.seq.saturating_add(1));
                            self.takeover_state = Some(TakeoverProjection {
                                turn_id,
                                state: next_state,
                                seq: next_seq,
                                reason_code,
                            });
                        }
                    }
                }
            }
            HostToAssistantMessage::NavigateAck { .. }
            | HostToAssistantMessage::HelloAck { .. }
            | HostToAssistantMessage::Shutdown { .. }
            | HostToAssistantMessage::Error { .. } => {}
        }
    }

    /// 断连只保留未知终态并清空未发出队列；重连不得重放音频、提交或控制命令。
    pub fn on_disconnect(&mut self) {
        self.handshake_accepted = false;
        self.binding_active = false;
        self.active_dictation = None;
        self.outbound_priority.clear();
        self.outbound_normal.clear();
        self.outbound_audio.clear();
        if self.pending_submit_request_id.take().is_some() {
            self.last_submit_status = Some(SubmitAckStatus::Unknown);
        }
        if let Some(to) = self.takeover_state.as_mut() {
            if to.state == TakeoverPhase::Stopping {
                to.state = TakeoverPhase::Unknown;
            }
        }
        self.phase = ProgressPhase::Disconnected;
    }
}
