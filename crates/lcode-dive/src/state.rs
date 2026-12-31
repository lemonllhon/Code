use std::collections::{HashSet, VecDeque};

use crate::protocol::{
    is_priority_control, ApprovalDecision, AssistantCapability, AssistantMode,
    AssistantPrefsSummary, AssistantToHostMessage, BindingStateKind, BindingSummary,
    BridgeErrorCode, ComputerUseSummary, ControlAckStatus, ControlKind, CuaTurnSummary,
    DictationEventKind, DictationTriggerMode, HostToAssistantMessage, LocaleKind, ModeCapabilities,
    ModelOption, ModelSelectionRef, NavDestination, OverlayEventPayload, PendingApprovalSummary,
    ProgressPhase, SelectedTarget, ShortcutActionKind, SubmitAckStatus, TakeoverPhase,
    TakeoverProjection, TargetCandidate, TargetPreviewMode, TargetPreviewStatus, TargetRef,
    TargetScope, TargetWindowHandle, ThemeKind, ThemeTokens, VoiceSummary, BRIDGE_PROTOCOL,
    BRIDGE_VERSION,
};

mod model_catalog;
mod stop;
mod submission;
mod voice;
const MAX_OUTBOUND_AUDIO_QUEUE: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalVoiceReflex {
    StopOrTakeover,
    ResolveApproval(ApprovalDecision),
}

/// 纯本地零延迟语音口令匹配：执行中可秒停，审批中可原地确认/拒绝，不污染对话草稿。
pub fn classify_local_voice_reflex(
    text: &str,
    has_active_work: bool,
    has_pending_approval: bool,
) -> Option<LocalVoiceReflex> {
    let norm = text
        .trim()
        .trim_matches(|c: char| matches!(c, '。' | '！' | '!' | '.' | ',' | '，' | '?' | '？'))
        .to_ascii_lowercase();
    if norm.is_empty() {
        return None;
    }
    if has_pending_approval && !text.trim().ends_with(['?', '？']) {
        if matches!(
            norm.as_str(),
            "确认" | "确认允许" | "允许一次" | "confirm" | "allow once"
        ) {
            return Some(LocalVoiceReflex::ResolveApproval(
                ApprovalDecision::AllowOnce,
            ));
        }
        if matches!(
            norm.as_str(),
            "不要" | "拒绝" | "取消" | "算了" | "不" | "deny" | "cancel" | "no" | "reject"
        ) {
            return Some(LocalVoiceReflex::ResolveApproval(ApprovalDecision::Deny));
        }
    }
    if has_active_work
        && matches!(
            norm.as_str(),
            "停" | "停止"
                | "停下"
                | "停下来"
                | "停止操作"
                | "暂停"
                | "停一下"
                | "先停一下"
                | "别动"
                | "不要动"
                | "取消"
                | "stop"
                | "cancel"
                | "abort"
        )
    {
        return Some(LocalVoiceReflex::StopOrTakeover);
    }
    None
}

fn looks_like_pointer_query(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "指针",
        "鼠标指",
        "这个按钮",
        "这是什么",
        "什么意思",
        "explain this",
        "what is this",
        "pointer",
        "cursor",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveDictationState {
    pub attempt_id: String,
    pub channel_generation: u64,
    pub last_event_seq: Option<u64>,
    pub interim_preview: String,
    pub ready: bool,
    approval_at_speech: Option<String>,
    interrupted: bool,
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
    pub default_model_display_name: Option<String>,
    pub selected_model: Option<ModelSelectionRef>,
    pub model_options: Vec<ModelOption>,
    pub model_provider_filter: Option<String>,
    pub model_vision_only: bool,
    model_catalog_revision: Option<u64>,
    pending_model_change: Option<model_catalog::PendingModelChange>,
    model_staging: Option<Vec<ModelOption>>,
    pub model_picker_open: bool,
    pub model_picker_scroll: usize,
    pub step_summary: Option<String>,
    pub plan_summary: Option<String>,
    pub tool_summary: Option<String>,
    pub reply_summary: Option<String>,
    pub reply_full: Option<String>,
    pub reply_scroll: usize,
    pub reply_expanded: bool,
    pub continuous_listening: bool,
    pub voice_finishing: bool,
    pub voice_speaking: bool,
    pub last_voice_text: Option<String>,
    pub voice_summary: Option<VoiceSummary>,
    pub computer_use_summary: Option<ComputerUseSummary>,
    pub assistant_prefs: AssistantPrefsSummary,
    pub theme: ThemeKind,
    pub theme_tokens: Option<ThemeTokens>,
    pub locale: LocaleKind,
    pub last_dictation_error: Option<String>,
    pub last_status_notice: Option<String>,
    pub last_progress_seq: u64,
    last_overlay_seq: u64,
    pub phase: ProgressPhase,
    pub active_foreground_execution_id: Option<String>,
    pub cua_turn: Option<CuaTurnSummary>,
    pub takeover_state: Option<TakeoverProjection>,
    pub pending_approval: Option<PendingApprovalSummary>,
    pub target_preview_status: Option<TargetPreviewStatus>,
    pub target_candidates: Vec<TargetCandidate>,
    pub selected_target: Option<SelectedTarget>,
    pub target_confirmed: bool,
    pub pending_shortcut_action: Option<(ShortcutActionKind, Option<DictationTriggerMode>)>,
    pub pending_bounds_update: Option<(i32, i32)>,
    pub pending_overlay_events: VecDeque<OverlayEventPayload>,
    pub pending_voice_reflex: Option<LocalVoiceReflex>,
    pub pending_auto_submit: bool,
    pending_voice_text: Option<String>,
    submitted_draft_version: Option<u64>,
    pub voice_exit_requested: bool,
    pub mode_user_overridden: bool,
    pub draft_text: String,
    pub draft_version: u64,
    pub selected_mode: AssistantMode,
    pub pending_submit_request_id: Option<String>,
    accepted_submit_request_id: Option<String>,
    submission: submission::SubmissionFlow,
    stopping: Option<stop::StopRequest>,
    pending_reset_request_id: Option<String>,
    pub last_submit_status: Option<SubmitAckStatus>,
    pub last_submit_reason_code: Option<String>,
    pub should_collapse_after_submit: bool,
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
                AssistantCapability::PointerReadOnly,
            ],
            binding: None,
            binding_active: false,
            workspace_display_name: None,
            session_display_name: None,
            model_display_name: None,
            default_model_display_name: None,
            selected_model: None,
            model_options: Vec::new(),
            model_provider_filter: None,
            model_vision_only: false,
            model_catalog_revision: None,
            pending_model_change: None,
            model_staging: None,
            model_picker_open: false,
            model_picker_scroll: 0,
            step_summary: None,
            plan_summary: None,
            tool_summary: None,
            reply_summary: None,
            reply_full: None,
            reply_scroll: 0,
            reply_expanded: false,
            continuous_listening: false,
            voice_finishing: false,
            voice_speaking: false,
            last_voice_text: None,
            voice_summary: None,
            computer_use_summary: None,
            assistant_prefs: AssistantPrefsSummary::default(),
            theme: ThemeKind::Dark,
            theme_tokens: None,
            locale: LocaleKind::ZhCn,
            last_dictation_error: None,
            last_status_notice: None,
            last_progress_seq: 0,
            last_overlay_seq: 0,
            phase: ProgressPhase::Idle,
            active_foreground_execution_id: None,
            cua_turn: None,
            takeover_state: None,
            pending_approval: None,
            target_preview_status: None,
            target_candidates: Vec::new(),
            selected_target: None,
            target_confirmed: false,
            pending_shortcut_action: None,
            pending_bounds_update: None,
            pending_overlay_events: VecDeque::new(),
            pending_voice_reflex: None,
            pending_auto_submit: false,
            pending_voice_text: None,
            submitted_draft_version: None,
            voice_exit_requested: false,
            mode_user_overridden: false,
            draft_text: String::new(),
            draft_version: 0,
            selected_mode: AssistantMode::Ask,
            pending_submit_request_id: None,
            accepted_submit_request_id: None,
            submission: submission::SubmissionFlow::default(),
            stopping: None,
            pending_reset_request_id: None,
            last_submit_status: None,
            last_submit_reason_code: None,
            should_collapse_after_submit: false,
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
        let next = text.into();
        if self.draft_text != next {
            self.draft_text = next;
            self.draft_version += 1;
        }
    }

    pub fn explain_mode_unavailable(&mut self, mode: AssistantMode) {
        let zh = self.is_zh();
        let mode_label = match (mode, zh) {
            (AssistantMode::Auto, true) => "「智能」",
            (AssistantMode::Auto, false) => "Auto",
            (AssistantMode::Look, true) => "「看一看」",
            (AssistantMode::Act, true) => "「帮我做」",
            (AssistantMode::Look, false) => "Look",
            (AssistantMode::Act, false) => "Act",
            (AssistantMode::Ask, true) => "「问一问」",
            (AssistantMode::Ask, false) => "Ask",
        };
        let msg = match &self.computer_use_summary {
            Some(cua) if !cua.enabled => {
                if zh {
                    format!("{mode_label} 需要先在 LCode 设置中开启电脑控制（点击前往）")
                } else {
                    format!("{mode_label} requires Computer Use enabled in Settings")
                }
            }
            Some(cua) if !cua.helper_compatible => {
                if zh {
                    format!("{mode_label} 需要兼容的本地 Computer Use Helper")
                } else {
                    format!("{mode_label} requires a compatible local Computer Use Helper")
                }
            }
            Some(cua) if !cua.permissions_ready => {
                if zh {
                    format!("{mode_label} 缺少系统辅助功能或屏幕录制权限")
                } else {
                    format!("{mode_label} is missing required OS permissions")
                }
            }
            _ => {
                if zh {
                    format!("{mode_label} 当前不可用，请检查 LCode 电脑控制设置")
                } else {
                    format!("{mode_label} unavailable; check Computer Use settings")
                }
            }
        };
        self.last_status_notice = Some(msg);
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

    pub fn queue_bounds_committed(
        &mut self,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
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
        if !(-32_768..=32_768).contains(&x)
            || !(-32_768..=32_768).contains(&y)
            || !(160..=1_600).contains(&width)
            || !(32..=1_200).contains(&height)
        {
            return Err(BridgeErrorCode::InvalidFrame);
        }
        self.enqueue_outbound(AssistantToHostMessage::BoundsCommitted {
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            x,
            y,
            width,
            height,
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

    fn session_is_busy(&self) -> bool {
        self.has_stoppable_work()
            || self.pending_approval.is_some()
            || matches!(
                self.phase,
                ProgressPhase::Running | ProgressPhase::WaitingApproval
            )
    }

    fn require_stop_notice(&self) -> String {
        if self.is_zh() {
            "请先停止当前任务"
        } else {
            "Stop the current task first"
        }
        .into()
    }

    /// 独立桌面助手一键新对话：宿主确认后才清除旧会话投影。
    pub fn queue_reset_session(
        &mut self,
        request_id: impl Into<String>,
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
        // 新建聊天不能先丢掉正在执行的身份，否则原任务会继续控制桌面却没有停止入口。
        if self.session_is_busy() {
            self.last_status_notice = Some(self.require_stop_notice());
            return Err(BridgeErrorCode::Busy);
        }
        if self.pending_reset_request_id.is_some() {
            return Err(BridgeErrorCode::Busy);
        }
        let id = request_id.into();
        self.enqueue_outbound(AssistantToHostMessage::ResetSession {
            request_id: id.clone(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
        })?;
        self.pending_reset_request_id = Some(id);
        self.discard_unsent_input();
        Ok(())
    }

    fn accept_reset_ack(&mut self, id: &str, status: ControlAckStatus, reason: Option<&str>) {
        if self.pending_reset_request_id.as_deref() != Some(id) {
            return;
        }
        self.pending_reset_request_id = None;
        if self.session_is_busy() || reason == Some("execution_active") {
            self.last_status_notice = Some(self.require_stop_notice());
            return;
        }
        if !matches!(
            status,
            ControlAckStatus::Accepted | ControlAckStatus::Duplicate
        ) {
            self.last_status_notice = Some(
                if self.is_zh() {
                    "新建会话未确认，请重试"
                } else {
                    "New chat unconfirmed. Retry."
                }
                .into(),
            );
            return;
        }
        self.stopping = None;
        self.reset_submission_flow();
        self.phase = ProgressPhase::Idle;
        self.step_summary = None;
        self.plan_summary = None;
        self.tool_summary = None;
        self.reply_summary = None;
        self.reply_full = None;
        self.reply_scroll = 0;
        self.reply_expanded = false;
        self.last_status_notice = None;
        self.last_dictation_error = None;
        self.last_voice_text = None;
        self.pending_approval = None;
        self.active_foreground_execution_id = None;
        self.cua_turn = None;
        self.takeover_state = None;
        self.pending_submit_request_id = None;
        self.model_picker_open = false;
    }

    pub fn effective_reply_text(&self) -> Option<&str> {
        self.reply_full
            .as_deref()
            .or(self.reply_summary.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "—")
    }

    pub fn scroll_reply(&mut self, delta: isize, total_lines: usize, visible_lines: usize) {
        let max_scroll = total_lines.saturating_sub(visible_lines);
        let next = (self.reply_scroll as isize + delta).clamp(0, max_scroll as isize);
        self.reply_scroll = next as usize;
    }

    pub fn toggle_reply_expanded(&mut self) {
        self.reply_expanded = !self.reply_expanded;
        if !self.reply_expanded {
            self.reply_scroll = 0;
        }
    }

    /// 小窗内直选模型：立即乐观更新芯片文案并关闭菜单，交由 Local Host 校验并写入唯一配置源。
    pub fn queue_select_model(
        &mut self,
        request_id: impl Into<String>,
        selection: Option<ModelSelectionRef>,
    ) -> Result<(), BridgeErrorCode> {
        self.model_picker_open = false;
        if !self.handshake_accepted {
            return Err(BridgeErrorCode::HandshakeRequired);
        }
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        let request_id = request_id.into();
        self.begin_model_change(&request_id);
        self.selected_model = selection.clone();
        self.model_display_name = selection.as_ref().map(|sel| {
            self.model_options
                .iter()
                .find(|o| o.provider_id == sel.provider_id && o.model_id == sel.model_id)
                .map(|o| o.label.clone())
                .unwrap_or_else(|| sel.model_id.clone())
        });
        self.enqueue_outbound(AssistantToHostMessage::SelectModel {
            request_id,
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            selection,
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
        if self.active_dictation.is_some() {
            return Err(BridgeErrorCode::InvalidFrame);
        }
        self.voice_finishing = false;
        self.voice_speaking = false;
        let attempt_id = attempt_id.into();
        let target_key = format!("assistant:{}:{}", binding.binding_id, self.draft_version);
        self.last_dictation_error = None;
        self.active_dictation = Some(ActiveDictationState {
            attempt_id: attempt_id.clone(),
            channel_generation: 0,
            last_event_seq: None,
            interim_preview: String::new(),
            ready: false,
            interrupted: false,
            approval_at_speech: None,
        });
        self.enqueue_outbound(AssistantToHostMessage::DictationStart {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            attempt_id,
            target_key,
            continuous: self.continuous_listening.then_some(true),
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
        let attempt_id = attempt_id.into();
        if self.voice_finishing
            || !self
                .active_dictation
                .as_ref()
                .is_some_and(|d| d.attempt_id == attempt_id)
        {
            return Err(BridgeErrorCode::InvalidFrame);
        }
        if seq == 0 {
            if let Some(dict) = self.active_dictation.as_mut() {
                dict.approval_at_speech = self
                    .pending_approval
                    .as_ref()
                    .map(|a| a.interaction_id.clone());
            }
        }
        self.enqueue_outbound(AssistantToHostMessage::DictationAudio {
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            attempt_id,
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
        let attempt_id = attempt_id.into();
        if self.voice_finishing
            || !self
                .active_dictation
                .as_ref()
                .is_some_and(|d| d.attempt_id == attempt_id)
        {
            return Err(BridgeErrorCode::InvalidFrame);
        }
        self.voice_finishing = true;
        self.voice_speaking = false;
        // 最终帧与 Finish 必须共用 FIFO，否则优先排空普通消息会吞掉语音尾部。
        self.outbound_audio
            .push_back(AssistantToHostMessage::DictationFinish {
                request_id: request_id.into(),
                binding_id: binding.binding_id,
                binding_generation: binding.binding_generation,
                attempt_id,
            });
        Ok(())
    }

    pub fn queue_dictation_cancel(
        &mut self,
        request_id: impl Into<String>,
        attempt_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        let attempt_id = attempt_id.into();
        if self
            .active_dictation
            .as_ref()
            .is_some_and(|d| d.attempt_id != attempt_id)
        {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        self.end_voice_session();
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
            attempt_id,
        })
    }

    pub fn set_mode(&mut self, mode: AssistantMode) {
        self.mode_user_overridden = true;
        if self.selected_mode != mode {
            // 切换模式只影响下一次明确提交；旧模式下预览/确认的目标必须失效重选。
            self.selected_mode = mode;
            self.target_confirmed = false;
            self.selected_target = None;
            self.target_preview_status = None;
            self.last_submit_reason_code = None;
        }
    }

    pub fn queue_resolve_approval(
        &mut self,
        request_id: impl Into<String>,
        decision: ApprovalDecision,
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
        let Some(pending) = self.pending_approval.clone() else {
            return Err(BridgeErrorCode::InvalidFrame);
        };
        // 详情跳转、用户输入与敏感审批不得被当作允许一次，缺少实际选项一律退回主窗口。
        if !pending.inline_decision_allowed() {
            return Err(BridgeErrorCode::ModeNotAllowed);
        }
        let option_id = match decision {
            ApprovalDecision::AllowOnce => pending.allow_once_option_id,
            ApprovalDecision::Deny => pending.deny_option_id,
        };
        self.enqueue_outbound(AssistantToHostMessage::ResolveApproval {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            interaction_id: pending.interaction_id,
            decision,
            option_id,
        })
    }

    pub fn mode_allowed(&self, mode: AssistantMode) -> bool {
        self.binding
            .as_ref()
            .is_some_and(|b| self.binding_active && b.mode_capabilities.allows(mode))
    }

    pub fn queue_target_preview_request(
        &mut self,
        request_id: impl Into<String>,
        mode: TargetPreviewMode,
        scope: Option<TargetScope>,
        selected_window: Option<TargetWindowHandle>,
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
        if !binding.mode_capabilities.allows(AssistantMode::from(mode)) {
            return Err(BridgeErrorCode::ModeNotAllowed);
        }
        self.target_confirmed = false;
        self.enqueue_outbound(AssistantToHostMessage::TargetPreviewRequest {
            request_id: request_id.into(),
            binding_id: binding.binding_id,
            binding_generation: binding.binding_generation,
            mode,
            scope,
            selected_window,
        })
    }

    pub fn confirm_selected_target(&mut self) -> bool {
        let valid = self.target_preview_status == Some(TargetPreviewStatus::Ready)
            && self
                .selected_target
                .as_ref()
                .is_some_and(|target| !target.protected_field);
        self.target_confirmed = valid;
        valid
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
        self.queue_message(
            request_id.into(),
            self.draft_text.trim().to_owned(),
            Some(self.draft_version),
        )
    }
    fn queue_message(
        &mut self,
        req_id: String,
        text: String,
        draft: Option<u64>,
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
        if self.stop_in_progress()
            || self.pending_reset_request_id.is_some()
            || self.pending_approval.is_some()
        {
            return Err(BridgeErrorCode::Busy);
        }
        if !binding.mode_capabilities.allows(self.selected_mode) {
            return Err(BridgeErrorCode::ModeNotAllowed);
        }
        if !self.seen_request_ids.insert(req_id.clone())
            || (draft.is_some()
                && self.submitted_draft_version == draft
                && self.pending_submit_request_id.is_some())
        {
            return Err(BridgeErrorCode::DuplicateRequest);
        }
        if text.is_empty() {
            return Err(BridgeErrorCode::InvalidFrame);
        }
        let (target_ref, auto_resolve_target, pointer_requested) = match self.selected_mode {
            AssistantMode::Ask => (None, None, None),
            AssistantMode::Auto => (
                None,
                Some(true),
                if looks_like_pointer_query(&text) {
                    Some(true)
                } else {
                    None
                },
            ),
            AssistantMode::Look | AssistantMode::Act => {
                if self.target_confirmed {
                    let Some(sel) = self.selected_target.as_ref() else {
                        return Err(BridgeErrorCode::ModeNotAllowed);
                    };
                    if sel.protected_field {
                        return Err(BridgeErrorCode::ModeNotAllowed);
                    }
                    (
                        Some(TargetRef {
                            ref_id: sel.ref_id.clone(),
                        }),
                        None,
                        None,
                    )
                } else if self.assistant_prefs.smooth_action_mode {
                    (
                        None,
                        Some(true),
                        if self.selected_mode == AssistantMode::Look {
                            Some(true)
                        } else {
                            None
                        },
                    )
                } else {
                    return Err(BridgeErrorCode::ModeNotAllowed);
                }
            }
        };
        self.target_confirmed = false;
        self.stage_submission(
            AssistantToHostMessage::Submit {
                request_id: req_id,
                binding_id: binding.binding_id,
                binding_generation: binding.binding_generation,
                draft_version: self.draft_version,
                text,
                mode: self.selected_mode,
                target_ref,
                auto_resolve_target,
                pointer_requested,
            },
            draft,
        );
        Ok(())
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
        self.discard_unsent_input();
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
                self.clear_model_catalog();
                self.handshake_accepted = accepted;
                if accepted {
                    self.capabilities = capabilities;
                    self.binding_active = binding.is_some();
                    self.binding = binding;
                    self.last_progress_seq = 0;
                    self.last_overlay_seq = 0;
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
            HostToAssistantMessage::Error { request_id, .. } => {
                // 桥接层可能在生成控制回执前拒绝过期请求，不能一直显示“正在停止”。
                if let Some(id) = request_id {
                    self.accept_model_ack(&id, ControlAckStatus::Rejected);
                    self.accept_stop_ack(&id, ControlAckStatus::Rejected, None);
                    self.accept_reset_ack(&id, ControlAckStatus::Rejected, None);
                }
                Ok(false)
            }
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
                if !self.matches_active_binding(&binding_id, binding_generation)
                    || state == BindingStateKind::Invalidated
                {
                    self.clear_model_catalog();
                    self.end_voice_session();
                    self.reset_submission_flow();
                    self.stopping = None;
                    self.accepted_submit_request_id = None;
                    self.pending_reset_request_id = None;
                    self.last_voice_text = None;
                    self.plan_summary = None;
                    self.tool_summary = None;
                    self.reply_summary = None;
                    self.reply_full = None;
                    self.reply_scroll = 0;
                    self.reply_expanded = false;
                    self.step_summary = None;
                    self.active_foreground_execution_id = None;
                    self.cua_turn = None;
                    self.pending_approval = None;
                    self.takeover_state = None;
                    self.phase = ProgressPhase::Idle;
                }
                // 会话切换时画布也要换代，不能让旧任务的标注跨绑定残留。
                self.last_overlay_seq = 0;
                self.pending_overlay_events.clear();
                self.pending_overlay_events
                    .push_back(OverlayEventPayload::Clear { id: None });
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
                        self.pending_approval = None;
                        self.selected_target = None;
                        self.target_candidates.clear();
                        self.target_preview_status = None;
                        self.target_confirmed = false;
                        self.outbound_audio.clear();
                        self.phase = ProgressPhase::Disconnected;
                    }
                }
            }
            HostToAssistantMessage::ModelCatalogPage {
                binding_id,
                binding_generation,
                config_revision,
                offset,
                last,
                model_options,
            } => {
                if self.matches_active_binding(&binding_id, binding_generation) {
                    self.accept_model_page(config_revision, offset, last, model_options);
                }
            }
            HostToAssistantMessage::ConfigSummary {
                config_revision,
                binding_id,
                binding_generation,
                theme,
                theme_tokens,
                locale,
                model_display_name,
                default_model_display_name,
                selected_model,
                model_options,
                voice_summary,
                computer_use_summary,
                mode_capabilities,
                assistant_prefs,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                if !self.begin_model_catalog(config_revision, model_options) {
                    return;
                }
                self.theme = theme;
                self.theme_tokens = theme_tokens;
                self.locale = locale;
                self.model_display_name = model_display_name;
                self.default_model_display_name = default_model_display_name;
                self.selected_model = selected_model;
                self.voice_summary = Some(voice_summary);
                self.computer_use_summary = Some(computer_use_summary);
                if let Some(prefs) = assistant_prefs {
                    self.assistant_prefs = prefs;
                    if prefs.smooth_action_mode
                        && !self.mode_user_overridden
                        && self.draft_text.is_empty()
                    {
                        self.selected_mode = AssistantMode::Auto;
                    }
                }
                if let Some(binding) = self.binding.as_mut() {
                    binding.mode_capabilities = mode_capabilities;
                }
                if !mode_capabilities.allows(self.selected_mode) {
                    self.selected_mode = if self.assistant_prefs.smooth_action_mode {
                        AssistantMode::Auto
                    } else {
                        AssistantMode::Ask
                    };
                    self.selected_target = None;
                    self.target_confirmed = false;
                }
            }
            HostToAssistantMessage::Progress {
                binding_id,
                binding_generation,
                progress_seq,
                phase,
                step_summary,
                plan_summary,
                tool_summary,
                reply_summary,
                reply_full,
                active_foreground_execution_id,
                cua_turn,
                takeover_state,
                pending_approval,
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
                let prev_reply_empty = self.effective_reply_text().is_none();
                self.plan_summary = plan_summary;
                self.tool_summary = tool_summary;
                self.reply_summary = reply_summary;
                self.reply_full = reply_full;
                if self.effective_reply_text().is_none() {
                    self.reply_scroll = 0;
                    self.reply_expanded = false;
                } else if prev_reply_empty {
                    self.reply_scroll = 0;
                }
                self.active_foreground_execution_id = active_foreground_execution_id;
                self.pending_approval = pending_approval;
                let previous_turn_id = self.cua_turn.as_ref().map(|t| t.turn_id.clone());
                self.cua_turn = cua_turn.clone();
                self.observe_submission_activity();
                self.observe_stop_progress();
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
                    let monotonic = self.takeover_state.as_ref().is_none_or(|prev| {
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
                reason_code,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                // 停止已接管这个请求的结算，晚到的提交回执不能删草稿或重新激活它。
                if self.pending_submit_request_id.as_deref() == Some(request_id.as_str())
                    && !self.stop_owns_submission(&request_id)
                {
                    self.pending_submit_request_id = None;
                    let submitted_draft = self.submitted_draft_version.take();
                    self.last_submit_status = Some(status);
                    self.last_submit_reason_code = reason_code.clone();
                    match status {
                        SubmitAckStatus::Accepted | SubmitAckStatus::Duplicate => {
                            self.accepted_submit_request_id = Some(request_id);
                            // 仅在宿主确认接纳后清空草稿并收拢为紧凑胶囊展示实时进度，避免失败丢字。
                            // 语音和异步回执均不能删除正在编辑的新稿。
                            if submitted_draft == Some(self.draft_version) {
                                self.set_draft("");
                            }
                            self.last_status_notice = None;
                            self.should_collapse_after_submit = submitted_draft.is_some();
                            if reason_code.as_deref() == Some("previous_task_interrupted") {
                                self.mark_interruption();
                            }
                        }
                        SubmitAckStatus::Rejected => {
                            self.target_confirmed = false;
                            self.last_status_notice = Some(match reason_code.as_deref() {
                                // 抢占失败时不能让用户误以为新指令还在排队，或把释放未确认当作已停止。
                                Some("approval_pending") => {
                                    if self.is_zh() {
                                        "请先处理当前审批，新指令未执行".into()
                                    } else {
                                        "Review the pending request first. New command not run."
                                            .into()
                                    }
                                }
                                Some("fault.command.sessionIdleTimeout") => {
                                    if self.is_zh() {
                                        "上个任务尚未退出，新指令未执行".into()
                                    } else {
                                        "Previous task still active. New command not run.".into()
                                    }
                                }
                                Some(
                                    "fault.command.cuaReleaseUnconfirmed"
                                    | "fault.command.cuaStaleTurn",
                                ) => {
                                    if self.is_zh() {
                                        "键鼠释放未确认，新指令未执行".into()
                                    } else {
                                        "Mouse/keyboard release unconfirmed. New command not run."
                                            .into()
                                    }
                                }
                                Some("protected_field") => {
                                    if self.is_zh() {
                                        "已拒绝读取密码或受保护输入框".into()
                                    } else {
                                        "Refused protected/password field".into()
                                    }
                                }
                                // Helper 不向指针查询暴露可编辑字段，不能把“这里”默认为当前焦点。
                                Some("pointer_unavailable") => {
                                    if self.is_zh() {
                                        "无法定位。请说“点搜索框”或先聚焦再输入".into()
                                    } else {
                                        "Name the field or focus it before typing".into()
                                    }
                                }
                                // 查询失败时切前台无济于事，区分无目标、冲突和读取失败，保留草稿。
                                Some("no_target_window") => {
                                    if self.is_zh() {
                                        "未找到前台窗口，请说出应用名，如“切到微信”".into()
                                    } else {
                                        "No foreground window. Name an app, e.g. “Switch to Firefox”.".into()
                                    }
                                }
                                Some("ambiguous_target_window") => {
                                    if self.is_zh() {
                                        "多个窗口同时报告焦点，请确认目标窗口".into()
                                    } else {
                                        "Multiple windows report focus. Confirm the target.".into()
                                    }
                                }
                                Some("window-list-failed") => {
                                    if self.is_zh() {
                                        "读取窗口列表失败，请检查电脑控制和系统权限".into()
                                    } else {
                                        "Could not list windows. Check Computer Use and system permissions.".into()
                                    }
                                }
                                Some("browser_target_required") => {
                                    if self.is_zh() {
                                        "请先切到要保留的浏览器标签页".into()
                                    } else {
                                        "Focus the browser tab to keep first".into()
                                    }
                                }
                                Some(
                                    "mode_not_allowed"
                                    | "permission-required"
                                    | "permission_required"
                                    | "helper-incompatible"
                                    | "unavailable",
                                ) => {
                                    if self.is_zh() {
                                        "请检查电脑控制设置和系统权限".into()
                                    } else {
                                        "Check Computer Use settings and permissions".into()
                                    }
                                }
                                Some("stale_generation") => {
                                    if self.is_zh() {
                                        "指令已失效，未执行".into()
                                    } else {
                                        "Expired command was not run".into()
                                    }
                                }
                                Some("target_changed" | "target_expired" | "window_changed") => {
                                    if self.is_zh() {
                                        "目标窗口已变化或超时，请重新确认".into()
                                    } else {
                                        "Target changed or expired; please re-confirm".into()
                                    }
                                }
                                Some(other) => {
                                    if self.is_zh() {
                                        format!("发送未通过（{other}），草稿已保留")
                                    } else {
                                        format!("Send rejected ({other}); draft kept")
                                    }
                                }
                                None => {
                                    if self.is_zh() {
                                        "发送被拒绝，草稿已保留".into()
                                    } else {
                                        "Send rejected; draft kept".into()
                                    }
                                }
                            });
                            if matches!(
                                reason_code.as_deref(),
                                Some(
                                    "protected_field"
                                        | "target_changed"
                                        | "target_expired"
                                        | "window_changed"
                                        | "no_target_window"
                                        | "ambiguous_target_window"
                                        | "window-list-failed"
                                        | "pointer_unavailable"
                                )
                            ) {
                                self.selected_target = None;
                                self.target_preview_status = match reason_code.as_deref() {
                                    Some("protected_field") => {
                                        Some(TargetPreviewStatus::ProtectedField)
                                    }
                                    _ => Some(TargetPreviewStatus::TargetChanged),
                                };
                            }
                        }
                        SubmitAckStatus::Unknown => {
                            self.last_status_notice = Some(if self.is_zh() {
                                "发送结果未知，请在 LCode 会话确认后再重试".into()
                            } else {
                                "Send outcome unknown; check LCode before retrying".into()
                            });
                        }
                    }
                }
            }
            HostToAssistantMessage::TargetPreview {
                binding_id,
                binding_generation,
                status,
                candidates,
                selected_target,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                self.target_preview_status = Some(status);
                self.target_candidates = candidates;
                self.selected_target = selected_target;
                self.target_confirmed = false;
            }
            HostToAssistantMessage::ShortcutAction {
                binding_id,
                binding_generation,
                action,
                trigger_mode,
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                self.pending_shortcut_action = Some((action, trigger_mode));
            }
            HostToAssistantMessage::BoundsUpdated {
                binding_id,
                binding_generation,
                x,
                y,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                self.pending_bounds_update = Some((x, y));
            }
            HostToAssistantMessage::OverlayEvent {
                binding_id,
                binding_generation,
                seq,
                event,
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation)
                    || seq <= self.last_overlay_seq
                {
                    return;
                }
                self.last_overlay_seq = seq;
                if !self.assistant_prefs.overlay_enabled {
                    return;
                }
                if self.pending_overlay_events.len() >= 64 {
                    self.pending_overlay_events.pop_front();
                }
                self.pending_overlay_events.push_back(event);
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
                self.accept_transcript(attempt_id, channel_generation, event_seq, kind, text);
            }
            HostToAssistantMessage::ControlAck {
                binding_id,
                binding_generation,
                request_id,
                control_kind,
                status,
                turn_id,
                reason_code,
                ..
            } => {
                if !self.matches_active_binding(&binding_id, binding_generation) {
                    return;
                }
                if control_kind == ControlKind::SelectModel {
                    self.accept_model_ack(&request_id, status);
                    return;
                }
                if control_kind == ControlKind::Stop {
                    self.accept_stop_ack(&request_id, status, reason_code.as_deref());
                    return;
                }
                if control_kind == ControlKind::ResetSession {
                    self.accept_reset_ack(&request_id, status, reason_code.as_deref());
                    return;
                }
                if control_kind == ControlKind::ResolveApproval {
                    if matches!(
                        status,
                        ControlAckStatus::Accepted
                            | ControlAckStatus::Duplicate
                            | ControlAckStatus::Stale
                    ) {
                        self.pending_approval = None;
                        self.last_status_notice = Some(if self.is_zh() {
                            "已回传审批决定".into()
                        } else {
                            "Approval decision sent".into()
                        });
                    } else {
                        self.last_status_notice = Some(if self.is_zh() {
                            "审批提交未通过，请在 LCode 主窗口确认".into()
                        } else {
                            "Approval failed; check LCode window".into()
                        });
                    }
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
        self.stopping = None;
        self.accepted_submit_request_id = None;
        self.pending_reset_request_id = None;
        self.end_voice_session();
        self.reset_submission_flow();
        self.pending_approval = None;
        self.pending_overlay_events.clear();
        self.pending_overlay_events
            .push_back(OverlayEventPayload::Clear { id: None });
        self.selected_target = None;
        self.target_candidates.clear();
        self.target_preview_status = None;
        self.target_confirmed = false;
        self.outbound_priority.clear();
        self.outbound_normal.clear();
        self.outbound_audio.clear();
        if let Some(to) = self.takeover_state.as_mut() {
            if to.state == TakeoverPhase::Stopping {
                to.state = TakeoverPhase::Unknown;
            }
        }
        self.phase = ProgressPhase::Disconnected;
    }
}
