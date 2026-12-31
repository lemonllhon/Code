use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const BRIDGE_PROTOCOL: &str = "lcode-dive-bridge";
pub const BRIDGE_VERSION: u32 = 1;
pub const MAX_CONTROL_FRAME_BYTES: usize = 64 * 1024;
pub const MAX_AUDIO_FRAME_BYTES: usize = 8 * 1024;
pub const MAX_AUDIO_PCM_BYTES: usize = 3_200;
pub const MAX_AUDIO_FRAMES: u32 = 1_200;
pub const MAX_SUBMIT_TEXT_CHARS: usize = 32_768;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AssistantMode {
    Auto,
    Ask,
    Look,
    Act,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalDecision {
    AllowOnce,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantPrefsSummary {
    pub voice_auto_submit: bool,
    pub smooth_action_mode: bool,
    pub vad_silence_auto_stop: bool,
    pub overlay_enabled: bool,
}

impl Default for AssistantPrefsSummary {
    fn default() -> Self {
        Self {
            voice_auto_submit: false,
            smooth_action_mode: false,
            vad_silence_auto_stop: false,
            overlay_enabled: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AssistantCapability {
    Draft,
    Progress,
    VoiceCapture,
    Takeover,
    PointerReadOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NavDestination {
    #[serde(rename = "session")]
    Session,
    #[serde(rename = "approval")]
    Approval,
    #[serde(rename = "settings.assistant")]
    SettingsAssistant,
    #[serde(rename = "settings.voice")]
    SettingsVoice,
    #[serde(rename = "settings.computerUse")]
    SettingsComputerUse,
    #[serde(rename = "settings.providers")]
    SettingsProviders,
    #[serde(rename = "settings.shortcuts")]
    SettingsShortcuts,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BridgeErrorCode {
    UnsupportedVersion,
    InvalidFrame,
    FrameTooLarge,
    HandshakeRequired,
    BindingMismatch,
    StaleGeneration,
    DuplicateRequest,
    ForbiddenCapability,
    AudioLimitExceeded,
    ModeNotAllowed,
    LocalOnly,
    Busy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModeCapabilities {
    pub ask: bool,
    pub look: bool,
    pub act: bool,
}

impl ModeCapabilities {
    pub fn allows(&self, mode: AssistantMode) -> bool {
        match mode {
            AssistantMode::Auto => self.ask,
            AssistantMode::Ask => self.ask,
            AssistantMode::Look => self.look,
            AssistantMode::Act => self.act,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BindingSummary {
    pub binding_id: String,
    pub binding_generation: u64,
    pub mode_capabilities: ModeCapabilities,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetRef {
    pub ref_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TargetPreviewMode {
    Look,
    Act,
}

impl From<TargetPreviewMode> for AssistantMode {
    fn from(mode: TargetPreviewMode) -> Self {
        match mode {
            TargetPreviewMode::Look => AssistantMode::Look,
            TargetPreviewMode::Act => AssistantMode::Act,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TargetScope {
    WindowSummary,
    Pointer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetWindowHandle {
    pub pid: u32,
    pub window_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetCandidate {
    pub pid: u32,
    pub window_id: u64,
    pub app_display_name: String,
    pub window_title: String,
    pub focused: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelectedTarget {
    pub ref_id: String,
    pub pid: u32,
    pub window_id: u64,
    pub app_display_name: String,
    pub window_title: String,
    pub scope: TargetScope,
    pub scope_summary: String,
    pub data_sent_to_model_summary: String,
    pub protected_field: bool,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetPreviewStatus {
    Ready,
    ProtectedField,
    WindowUnavailable,
    TargetChanged,
    CapabilityUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutActionKind {
    Summon,
    ToggleDictation,
    Takeover,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DictationTriggerMode {
    ClickToToggle,
    PushToTalk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BindingStateKind {
    Bound,
    Invalidated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThemeKind {
    Light,
    Dark,
    System,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelOption {
    pub provider_id: String,
    pub model_id: String,
    pub label: String,
    pub provider_name: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub supports_vision_input: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelSelectionRef {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThemeTokens {
    pub bg: String,
    pub surface: String,
    pub surface_hover: String,
    pub border: String,
    pub fg: String,
    pub subtle: String,
    pub muted: String,
    pub accent: String,
    pub btn_fg: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LocaleKind {
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VoiceSummary {
    pub enabled: bool,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub primary_channel_label: Option<String>,
    pub fallback_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComputerUseSummary {
    pub enabled: bool,
    pub helper_compatible: bool,
    pub permissions_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProgressPhase {
    Idle,
    Running,
    WaitingApproval,
    Completed,
    Error,
    Disconnected,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TakeoverPhase {
    Stopping,
    Released,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CuaTurnSummary {
    pub turn_id: String,
    pub tool_call_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TakeoverProjection {
    pub turn_id: String,
    pub state: TakeoverPhase,
    pub seq: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingApprovalSummary {
    pub interaction_id: String,
    pub summary: String,
    pub scope_display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_once_option_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deny_option_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubmitAckStatus {
    Accepted,
    Duplicate,
    Rejected,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DictationEventKind {
    Ready,
    Interim,
    Fallback,
    Final,
    Error,
    Busy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlKind {
    Stop,
    TakeOverComputerUse,
    ResolveApproval,
    ResetSession,
    SelectModel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlAckStatus {
    Accepted,
    Duplicate,
    Rejected,
    Unconfirmed,
    Stale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShutdownReason {
    AppQuit,
    OwnerClosed,
    BindingInvalidated,
    ProtocolError,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BoundsUpdateReason {
    DisplayRemoved,
    OutOfBounds,
    UserReset,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum OverlayBoxStyle {
    #[default]
    Focus,
    Teach,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum OverlayEventPayload {
    #[serde(rename = "cursorMove", rename_all = "camelCase")]
    CursorMove {
        x: i32,
        y: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        duration_ms: Option<u32>,
    },
    #[serde(rename = "clickRipple", rename_all = "camelCase")]
    ClickRipple {
        x: i32,
        y: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        button: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename = "dragPath", rename_all = "camelCase")]
    DragPath {
        from_x: i32,
        from_y: i32,
        to_x: i32,
        to_y: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    #[serde(rename = "highlightBox", rename_all = "camelCase")]
    HighlightBox {
        id: String,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default)]
        style: OverlayBoxStyle,
        #[serde(skip_serializing_if = "Option::is_none")]
        ttl_ms: Option<u32>,
    },
    #[serde(rename = "arrowHint", rename_all = "camelCase")]
    ArrowHint {
        id: String,
        from_x: i32,
        from_y: i32,
        to_x: i32,
        to_y: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ttl_ms: Option<u32>,
    },
    #[serde(rename = "clear", rename_all = "camelCase")]
    Clear {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum AssistantToHostMessage {
    #[serde(rename = "assistant.hello", rename_all = "camelCase")]
    Hello {
        protocol: String,
        protocol_version: u32,
        assistant_version: String,
        pid: u32,
        nonce: String,
        capabilities: Vec<AssistantCapability>,
    },
    #[serde(rename = "assistant.resyncRequest", rename_all = "camelCase")]
    ResyncRequest {
        binding_id: String,
        binding_generation: u64,
        last_progress_seq: u64,
    },
    #[serde(rename = "assistant.submit", rename_all = "camelCase")]
    Submit {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        draft_version: u64,
        text: String,
        mode: AssistantMode,
        #[serde(skip_serializing_if = "Option::is_none")]
        target_ref: Option<TargetRef>,
        #[serde(skip_serializing_if = "Option::is_none")]
        auto_resolve_target: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pointer_requested: Option<bool>,
    },
    #[serde(rename = "assistant.navigate", rename_all = "camelCase")]
    Navigate {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        destination: NavDestination,
    },
    #[serde(rename = "assistant.resetSession", rename_all = "camelCase")]
    ResetSession {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
    },
    #[serde(rename = "assistant.selectModel", rename_all = "camelCase")]
    SelectModel {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        selection: Option<ModelSelectionRef>,
    },
    #[serde(rename = "assistant.dictationStart", rename_all = "camelCase")]
    DictationStart {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        attempt_id: String,
        target_key: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        continuous: Option<bool>,
    },
    #[serde(rename = "assistant.dictationAudio", rename_all = "camelCase")]
    DictationAudio {
        binding_id: String,
        binding_generation: u64,
        attempt_id: String,
        seq: u32,
        pcm_base64: String,
    },
    #[serde(rename = "assistant.dictationFinish", rename_all = "camelCase")]
    DictationFinish {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        attempt_id: String,
    },
    #[serde(rename = "assistant.dictationCancel", rename_all = "camelCase")]
    DictationCancel {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        attempt_id: String,
    },
    #[serde(rename = "assistant.stop", rename_all = "camelCase")]
    Stop {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        expected_foreground_execution_id: String,
    },
    #[serde(rename = "assistant.cancelSubmission", rename_all = "camelCase")]
    CancelSubmission {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        expected_submit_request_id: String,
    },
    #[serde(rename = "assistant.takeOverComputerUse", rename_all = "camelCase")]
    TakeOverComputerUse {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        expected_turn_id: String,
    },
    #[serde(rename = "assistant.targetPreviewRequest", rename_all = "camelCase")]
    TargetPreviewRequest {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        mode: TargetPreviewMode,
        #[serde(skip_serializing_if = "Option::is_none")]
        scope: Option<TargetScope>,
        #[serde(skip_serializing_if = "Option::is_none")]
        selected_window: Option<TargetWindowHandle>,
    },
    #[serde(rename = "assistant.resolveApproval", rename_all = "camelCase")]
    ResolveApproval {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        interaction_id: String,
        decision: ApprovalDecision,
        #[serde(skip_serializing_if = "Option::is_none")]
        option_id: Option<String>,
    },
    #[serde(rename = "assistant.boundsCommitted", rename_all = "camelCase")]
    BoundsCommitted {
        binding_id: String,
        binding_generation: u64,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
    #[serde(rename = "assistant.error", rename_all = "camelCase")]
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        code: BridgeErrorCode,
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
pub enum HostToAssistantMessage {
    #[serde(rename = "host.helloAck", rename_all = "camelCase")]
    HelloAck {
        protocol: String,
        protocol_version: u32,
        accepted: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        error_code: Option<BridgeErrorCode>,
        capabilities: Vec<AssistantCapability>,
        binding: Option<BindingSummary>,
    },
    #[serde(rename = "host.bindingUpdated", rename_all = "camelCase")]
    BindingUpdated {
        binding_id: String,
        binding_generation: u64,
        state: BindingStateKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        workspace_display_name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        session_display_name: Option<String>,
        mode_capabilities: ModeCapabilities,
    },
    #[serde(rename = "host.configSummary", rename_all = "camelCase")]
    ConfigSummary {
        binding_id: String,
        binding_generation: u64,
        config_revision: u64,
        theme: ThemeKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        theme_tokens: Option<ThemeTokens>,
        locale: LocaleKind,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_display_name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        default_model_display_name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        selected_model: Option<ModelSelectionRef>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_options: Option<Vec<ModelOption>>,
        voice_summary: VoiceSummary,
        computer_use_summary: ComputerUseSummary,
        mode_capabilities: ModeCapabilities,
        #[serde(skip_serializing_if = "Option::is_none")]
        assistant_prefs: Option<AssistantPrefsSummary>,
    },
    #[serde(rename = "host.modelCatalogPage", rename_all = "camelCase")]
    ModelCatalogPage {
        binding_id: String,
        binding_generation: u64,
        config_revision: u64,
        offset: usize,
        last: bool,
        model_options: Vec<ModelOption>,
    },
    #[serde(rename = "host.progress", rename_all = "camelCase")]
    Progress {
        binding_id: String,
        binding_generation: u64,
        progress_seq: u64,
        phase: ProgressPhase,
        #[serde(skip_serializing_if = "Option::is_none")]
        step_summary: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        plan_summary: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tool_summary: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reply_summary: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_full: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        target_app_display_name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        active_foreground_execution_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cua_turn: Option<CuaTurnSummary>,
        #[serde(skip_serializing_if = "Option::is_none")]
        takeover_state: Option<TakeoverProjection>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pending_approval: Option<PendingApprovalSummary>,
    },
    #[serde(rename = "host.submitAck", rename_all = "camelCase")]
    SubmitAck {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        status: SubmitAckStatus,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason_code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        command_id: Option<String>,
    },
    #[serde(rename = "host.navigateAck", rename_all = "camelCase")]
    NavigateAck {
        request_id: String,
        accepted: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason_code: Option<String>,
    },
    #[serde(rename = "host.dictationEvent", rename_all = "camelCase")]
    DictationEvent {
        binding_id: String,
        binding_generation: u64,
        attempt_id: String,
        channel_generation: u64,
        event_seq: u64,
        kind: DictationEventKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        channel_label: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason_code: Option<String>,
    },
    #[serde(rename = "host.controlAck", rename_all = "camelCase")]
    ControlAck {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        control_kind: ControlKind,
        status: ControlAckStatus,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason_code: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
    },
    #[serde(rename = "host.targetPreview", rename_all = "camelCase")]
    TargetPreview {
        request_id: String,
        binding_id: String,
        binding_generation: u64,
        mode: TargetPreviewMode,
        status: TargetPreviewStatus,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason_code: Option<String>,
        candidates: Vec<TargetCandidate>,
        #[serde(skip_serializing_if = "Option::is_none")]
        selected_target: Option<SelectedTarget>,
    },
    #[serde(rename = "host.shortcutAction", rename_all = "camelCase")]
    ShortcutAction {
        binding_id: String,
        binding_generation: u64,
        action: ShortcutActionKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        trigger_mode: Option<DictationTriggerMode>,
    },
    #[serde(rename = "host.boundsUpdated", rename_all = "camelCase")]
    BoundsUpdated {
        binding_id: String,
        binding_generation: u64,
        x: i32,
        y: i32,
        reason: BoundsUpdateReason,
    },
    #[serde(rename = "host.overlayEvent", rename_all = "camelCase")]
    OverlayEvent {
        binding_id: String,
        binding_generation: u64,
        seq: u64,
        event: OverlayEventPayload,
    },
    #[serde(rename = "host.shutdown", rename_all = "camelCase")]
    Shutdown { reason: ShutdownReason },
    #[serde(rename = "host.error", rename_all = "camelCase")]
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        code: BridgeErrorCode,
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub code: BridgeErrorCode,
    pub message: String,
}

impl ParseError {
    fn new(code: BridgeErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub fn is_priority_control(msg: &AssistantToHostMessage) -> bool {
    matches!(
        msg,
        AssistantToHostMessage::Stop { .. }
            | AssistantToHostMessage::CancelSubmission { .. }
            | AssistantToHostMessage::TakeOverComputerUse { .. }
            | AssistantToHostMessage::ResolveApproval { .. }
            | AssistantToHostMessage::DictationCancel { .. }
    )
}

fn is_allowed_capability(name: &str) -> bool {
    matches!(
        name,
        "draft" | "progress" | "voiceCapture" | "takeover" | "pointerReadOnly"
    )
}

fn non_empty_bounded(value: &str, max: usize) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty() && trimmed.len() <= max
}

fn precheck_raw(raw_line: &str) -> Result<Value, ParseError> {
    if raw_line.is_empty() || raw_line.contains('\n') || raw_line.contains('\r') {
        return Err(ParseError::new(
            BridgeErrorCode::InvalidFrame,
            "Bridge frame must be a single NDJSON line",
        ));
    }
    let raw_bytes = raw_line.len();
    if raw_bytes > MAX_CONTROL_FRAME_BYTES {
        return Err(ParseError::new(
            BridgeErrorCode::FrameTooLarge,
            "Bridge frame exceeded 64 KiB limit",
        ));
    }
    let value: Value = serde_json::from_str(raw_line).map_err(|_| {
        ParseError::new(
            BridgeErrorCode::InvalidFrame,
            "Bridge frame is not valid JSON",
        )
    })?;
    let Some(obj) = value.as_object() else {
        return Err(ParseError::new(
            BridgeErrorCode::InvalidFrame,
            "Bridge frame must be a JSON object",
        ));
    };
    let msg_type = obj.get("type").and_then(Value::as_str).unwrap_or("");
    if msg_type == "assistant.hello" || msg_type == "host.helloAck" {
        let proto_ok = obj.get("protocol").and_then(Value::as_str) == Some(BRIDGE_PROTOCOL);
        let ver_ok =
            obj.get("protocolVersion").and_then(Value::as_u64) == Some(BRIDGE_VERSION as u64);
        if !proto_ok || !ver_ok {
            return Err(ParseError::new(
                BridgeErrorCode::UnsupportedVersion,
                "Unsupported desktop assistant bridge protocol or version",
            ));
        }
        if let Some(caps) = obj.get("capabilities").and_then(Value::as_array) {
            if caps
                .iter()
                .any(|c| c.as_str().is_none_or(|s| !is_allowed_capability(s)))
            {
                return Err(ParseError::new(
                    BridgeErrorCode::ForbiddenCapability,
                    "Desktop assistant requested or advertised a forbidden capability",
                ));
            }
        }
    }
    if msg_type == "assistant.dictationAudio" {
        if raw_bytes > MAX_AUDIO_FRAME_BYTES {
            return Err(ParseError::new(
                BridgeErrorCode::FrameTooLarge,
                "Audio frame exceeded 8 KiB wire limit",
            ));
        }
        if let Some(seq) = obj.get("seq").and_then(Value::as_u64) {
            if seq >= MAX_AUDIO_FRAMES as u64 {
                return Err(ParseError::new(
                    BridgeErrorCode::AudioLimitExceeded,
                    "Audio frame sequence exceeded 120s dictation limit",
                ));
            }
        }
        if let Some(pcm_b64) = obj.get("pcmBase64").and_then(Value::as_str) {
            if let Ok(bytes) = STANDARD.decode(pcm_b64) {
                if bytes.len() > MAX_AUDIO_PCM_BYTES {
                    return Err(ParseError::new(
                        BridgeErrorCode::AudioLimitExceeded,
                        "Audio PCM payload exceeded 3200-byte limit",
                    ));
                }
            }
        }
    }
    Ok(value)
}

fn validate_assistant_message(msg: &AssistantToHostMessage) -> Result<(), ParseError> {
    let invalid = |m: &str| Err(ParseError::new(BridgeErrorCode::InvalidFrame, m));
    match msg {
        AssistantToHostMessage::Hello {
            protocol,
            protocol_version,
            assistant_version,
            pid,
            nonce,
            capabilities,
        } => {
            if protocol != BRIDGE_PROTOCOL || *protocol_version != BRIDGE_VERSION {
                return Err(ParseError::new(
                    BridgeErrorCode::UnsupportedVersion,
                    "Unsupported protocol version",
                ));
            }
            if !non_empty_bounded(assistant_version, 64)
                || *pid == 0
                || !non_empty_bounded(nonce, 256)
                || capabilities.len() > 16
            {
                return invalid("Invalid hello fields");
            }
        }
        AssistantToHostMessage::ResyncRequest { binding_id, .. } => {
            if !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid bindingId");
            }
        }
        AssistantToHostMessage::Submit {
            request_id,
            binding_id,
            text,
            target_ref,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || text.is_empty()
                || text.chars().count() > MAX_SUBMIT_TEXT_CHARS
            {
                return invalid("Invalid submit fields");
            }
            if let Some(t) = target_ref {
                if !non_empty_bounded(&t.ref_id, 256) {
                    return invalid("Invalid targetRef.refId");
                }
            }
        }
        AssistantToHostMessage::Navigate {
            request_id,
            binding_id,
            ..
        }
        | AssistantToHostMessage::ResetSession {
            request_id,
            binding_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256) || !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid navigate/reset fields");
            }
        }
        AssistantToHostMessage::SelectModel {
            request_id,
            binding_id,
            selection,
            ..
        } => {
            if !non_empty_bounded(request_id, 256) || !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid selectModel header");
            }
            if let Some(sel) = selection {
                if !valid_model_field(&sel.provider_id) || !valid_model_field(&sel.model_id) {
                    return invalid("Invalid selectModel selection");
                }
            }
        }
        AssistantToHostMessage::DictationStart {
            request_id,
            binding_id,
            attempt_id,
            target_key,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || !non_empty_bounded(attempt_id, 256)
                || !non_empty_bounded(target_key, 1024)
            {
                return invalid("Invalid dictationStart fields");
            }
        }
        AssistantToHostMessage::DictationAudio {
            binding_id,
            attempt_id,
            seq,
            pcm_base64,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256) || !non_empty_bounded(attempt_id, 256) {
                return invalid("Invalid dictationAudio header");
            }
            if *seq >= MAX_AUDIO_FRAMES {
                return Err(ParseError::new(
                    BridgeErrorCode::AudioLimitExceeded,
                    "Audio sequence out of bounds",
                ));
            }
            if pcm_base64.len() < 4 || pcm_base64.len() > 4_400 || pcm_base64.len() % 4 != 0 {
                return invalid("Invalid PCM base64 length");
            }
            let decoded = STANDARD.decode(pcm_base64).map_err(|_| {
                ParseError::new(BridgeErrorCode::InvalidFrame, "Invalid PCM base64")
            })?;
            if decoded.is_empty() {
                return invalid("Empty PCM frame");
            }
            if decoded.len() > MAX_AUDIO_PCM_BYTES {
                return Err(ParseError::new(
                    BridgeErrorCode::AudioLimitExceeded,
                    "PCM exceeds 3200 bytes",
                ));
            }
            if decoded.len() % 2 != 0 {
                return invalid("PCM s16le byte count must be even");
            }
        }
        AssistantToHostMessage::DictationFinish {
            request_id,
            binding_id,
            attempt_id,
            ..
        }
        | AssistantToHostMessage::DictationCancel {
            request_id,
            binding_id,
            attempt_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || !non_empty_bounded(attempt_id, 256)
            {
                return invalid("Invalid dictation control fields");
            }
        }
        AssistantToHostMessage::Stop {
            request_id,
            binding_id,
            expected_foreground_execution_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || !non_empty_bounded(expected_foreground_execution_id, 256)
            {
                return invalid("Invalid stop fields");
            }
        }
        AssistantToHostMessage::CancelSubmission {
            request_id,
            binding_id,
            expected_submit_request_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || !non_empty_bounded(expected_submit_request_id, 256)
            {
                return invalid("Invalid cancelSubmission fields");
            }
        }
        AssistantToHostMessage::TakeOverComputerUse {
            request_id,
            binding_id,
            expected_turn_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || !non_empty_bounded(expected_turn_id, 256)
            {
                return invalid("Invalid takeOverComputerUse fields");
            }
        }
        AssistantToHostMessage::TargetPreviewRequest {
            request_id,
            binding_id,
            selected_window,
            ..
        } => {
            if !non_empty_bounded(request_id, 256) || !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid targetPreviewRequest header");
            }
            if let Some(win) = selected_window {
                if win.pid == 0 {
                    return invalid("Invalid selectedWindow.pid");
                }
            }
        }
        AssistantToHostMessage::ResolveApproval {
            request_id,
            binding_id,
            interaction_id,
            option_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || !non_empty_bounded(interaction_id, 256)
            {
                return invalid("Invalid resolveApproval header");
            }
            if let Some(opt) = option_id {
                if !non_empty_bounded(opt, 256) {
                    return invalid("Invalid resolveApproval optionId");
                }
            }
        }
        AssistantToHostMessage::BoundsCommitted {
            binding_id,
            x,
            y,
            width,
            height,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256)
                || !(-32_768..=32_768).contains(x)
                || !(-32_768..=32_768).contains(y)
                || !(160..=1_600).contains(width)
                || !(32..=1_200).contains(height)
            {
                return invalid("Invalid boundsCommitted values");
            }
        }
        AssistantToHostMessage::Error {
            request_id,
            message,
            ..
        } => {
            if let Some(req) = request_id {
                if !non_empty_bounded(req, 256) {
                    return invalid("Invalid requestId");
                }
            }
            if !non_empty_bounded(message, 1024) {
                return invalid("Invalid error message");
            }
        }
    }
    Ok(())
}

// Host 的模型字段按 UTF-16 计长。用 UTF-8 字节数会把合法的长中文供应商名误判为整帧无效。
fn valid_model_field(value: &str) -> bool {
    !value.trim().is_empty() && value.encode_utf16().count() <= 256
}

fn valid_model_options(options: &[ModelOption]) -> bool {
    options.len() <= 48
        && options.iter().all(|opt| {
            valid_model_field(&opt.provider_id)
                && valid_model_field(&opt.model_id)
                && valid_model_field(&opt.label)
                && valid_model_field(&opt.provider_name)
        })
}

fn validate_host_message(msg: &HostToAssistantMessage) -> Result<(), ParseError> {
    let invalid = |m: &str| Err(ParseError::new(BridgeErrorCode::InvalidFrame, m));
    match msg {
        HostToAssistantMessage::HelloAck {
            protocol,
            protocol_version,
            capabilities,
            binding,
            ..
        } => {
            if protocol != BRIDGE_PROTOCOL || *protocol_version != BRIDGE_VERSION {
                return Err(ParseError::new(
                    BridgeErrorCode::UnsupportedVersion,
                    "Unsupported protocol version",
                ));
            }
            if capabilities.len() > 16 {
                return invalid("Too many capabilities");
            }
            if let Some(b) = binding {
                if !non_empty_bounded(&b.binding_id, 256) {
                    return invalid("Invalid bindingId");
                }
            }
        }
        HostToAssistantMessage::BindingUpdated { binding_id, .. } => {
            if !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid bindingId");
            }
        }
        HostToAssistantMessage::ConfigSummary {
            binding_id,
            selected_model,
            model_options,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid bindingId");
            }
            if let Some(sel) = selected_model {
                if !valid_model_field(&sel.provider_id) || !valid_model_field(&sel.model_id) {
                    return invalid("Invalid selectedModel");
                }
            }
            if model_options
                .as_deref()
                .is_some_and(|options| !valid_model_options(options))
            {
                return invalid("Invalid modelOptions");
            }
        }
        HostToAssistantMessage::ModelCatalogPage {
            binding_id,
            offset,
            model_options,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256)
                || model_options.is_empty()
                || offset.saturating_add(model_options.len()) > 65536
                || !valid_model_options(model_options)
            {
                return invalid("Invalid modelCatalogPage");
            }
        }
        HostToAssistantMessage::Progress {
            binding_id,
            progress_seq,
            plan_summary,
            tool_summary,
            reply_summary,
            reply_full,
            takeover_state,
            cua_turn,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256) || *progress_seq == 0 {
                return invalid("Invalid progress header");
            }
            for summary in [plan_summary, tool_summary, reply_summary]
                .into_iter()
                .flatten()
            {
                if summary.trim().is_empty() || summary.encode_utf16().count() > 512 {
                    return invalid("Invalid progress summary");
                }
            }
            if let Some(full) = reply_full {
                if full.trim().is_empty() || full.encode_utf16().count() > 8_192 {
                    return invalid("Invalid replyFull");
                }
            }
            if let Some(cua) = cua_turn {
                if !non_empty_bounded(&cua.turn_id, 256)
                    || !non_empty_bounded(&cua.tool_call_id, 256)
                {
                    return invalid("Invalid cuaTurn");
                }
            }
            if let Some(to) = takeover_state {
                if !non_empty_bounded(&to.turn_id, 256) || to.seq == 0 {
                    return invalid("Invalid takeoverState");
                }
            }
        }
        HostToAssistantMessage::SubmitAck {
            request_id,
            binding_id,
            ..
        }
        | HostToAssistantMessage::ControlAck {
            request_id,
            binding_id,
            ..
        } => {
            if !non_empty_bounded(request_id, 256) || !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid ack header");
            }
        }
        HostToAssistantMessage::NavigateAck { request_id, .. } => {
            if !non_empty_bounded(request_id, 256) {
                return invalid("Invalid requestId");
            }
        }
        HostToAssistantMessage::DictationEvent {
            binding_id,
            attempt_id,
            text,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256) || !non_empty_bounded(attempt_id, 256) {
                return invalid("Invalid dictationEvent header");
            }
            if let Some(t) = text {
                if t.chars().count() > MAX_SUBMIT_TEXT_CHARS {
                    return invalid("Dictation text too long");
                }
            }
        }
        HostToAssistantMessage::TargetPreview {
            request_id,
            binding_id,
            candidates,
            selected_target,
            ..
        } => {
            if !non_empty_bounded(request_id, 256)
                || !non_empty_bounded(binding_id, 256)
                || candidates.len() > 16
            {
                return invalid("Invalid targetPreview header");
            }
            for c in candidates {
                if c.pid == 0
                    || !non_empty_bounded(&c.app_display_name, 256)
                    || !non_empty_bounded(&c.window_title, 256)
                {
                    return invalid("Invalid targetPreview candidate");
                }
            }
            if let Some(sel) = selected_target {
                if sel.pid == 0
                    || sel.expires_at_ms == 0
                    || !non_empty_bounded(&sel.ref_id, 256)
                    || !non_empty_bounded(&sel.app_display_name, 256)
                    || !non_empty_bounded(&sel.window_title, 256)
                    || !non_empty_bounded(&sel.scope_summary, 1024)
                    || !non_empty_bounded(&sel.data_sent_to_model_summary, 1024)
                {
                    return invalid("Invalid targetPreview selectedTarget");
                }
            }
        }
        HostToAssistantMessage::ShortcutAction { binding_id, .. } => {
            if !non_empty_bounded(binding_id, 256) {
                return invalid("Invalid shortcutAction bindingId");
            }
        }
        HostToAssistantMessage::BoundsUpdated {
            binding_id, x, y, ..
        } => {
            if !non_empty_bounded(binding_id, 256)
                || !(-32_768..=32_768).contains(x)
                || !(-32_768..=32_768).contains(y)
            {
                return invalid("Invalid boundsUpdated values");
            }
        }
        HostToAssistantMessage::OverlayEvent {
            binding_id,
            seq,
            event,
            ..
        } => {
            if !non_empty_bounded(binding_id, 256) || *seq == 0 {
                return invalid("Invalid overlayEvent header");
            }
            let coord_ok = |v: i32| (-32_768..=32_768).contains(&v);
            match event {
                OverlayEventPayload::CursorMove {
                    x,
                    y,
                    label,
                    duration_ms,
                } => {
                    if !coord_ok(*x)
                        || !coord_ok(*y)
                        || label.as_deref().is_some_and(|l| !non_empty_bounded(l, 128))
                        || duration_ms.is_some_and(|d| !(16..=2_000).contains(&d))
                    {
                        return invalid("Invalid cursorMove overlay event");
                    }
                }
                OverlayEventPayload::ClickRipple {
                    x,
                    y,
                    button,
                    label,
                } => {
                    if !coord_ok(*x)
                        || !coord_ok(*y)
                        || button
                            .as_deref()
                            .is_some_and(|b| !matches!(b, "left" | "right" | "middle"))
                        || label.as_deref().is_some_and(|l| !non_empty_bounded(l, 128))
                    {
                        return invalid("Invalid clickRipple overlay event");
                    }
                }
                OverlayEventPayload::DragPath {
                    from_x,
                    from_y,
                    to_x,
                    to_y,
                    label,
                } => {
                    if !coord_ok(*from_x)
                        || !coord_ok(*from_y)
                        || !coord_ok(*to_x)
                        || !coord_ok(*to_y)
                        || label.as_deref().is_some_and(|l| !non_empty_bounded(l, 128))
                    {
                        return invalid("Invalid dragPath overlay event");
                    }
                }
                OverlayEventPayload::HighlightBox {
                    id,
                    x,
                    y,
                    width,
                    height,
                    label,
                    ttl_ms,
                    ..
                } => {
                    if !non_empty_bounded(id, 256)
                        || !coord_ok(*x)
                        || !coord_ok(*y)
                        || !(1..=16_384).contains(width)
                        || !(1..=16_384).contains(height)
                        || label.as_deref().is_some_and(|l| !non_empty_bounded(l, 128))
                        || ttl_ms.is_some_and(|t| !(100..=30_000).contains(&t))
                    {
                        return invalid("Invalid highlightBox overlay event");
                    }
                }
                OverlayEventPayload::ArrowHint {
                    id,
                    from_x,
                    from_y,
                    to_x,
                    to_y,
                    label,
                    ttl_ms,
                } => {
                    if !non_empty_bounded(id, 256)
                        || !coord_ok(*from_x)
                        || !coord_ok(*from_y)
                        || !coord_ok(*to_x)
                        || !coord_ok(*to_y)
                        || label.as_deref().is_some_and(|l| !non_empty_bounded(l, 128))
                        || ttl_ms.is_some_and(|t| !(100..=30_000).contains(&t))
                    {
                        return invalid("Invalid arrowHint overlay event");
                    }
                }
                OverlayEventPayload::Clear { id } => {
                    if id.as_deref().is_some_and(|v| !non_empty_bounded(v, 256)) {
                        return invalid("Invalid clear overlay id");
                    }
                }
            }
        }
        HostToAssistantMessage::Shutdown { .. } => {}
        HostToAssistantMessage::Error {
            request_id,
            message,
            ..
        } => {
            if let Some(req) = request_id {
                if !non_empty_bounded(req, 256) {
                    return invalid("Invalid requestId");
                }
            }
            if !non_empty_bounded(message, 1024) {
                return invalid("Invalid error message");
            }
        }
    }
    Ok(())
}

pub fn parse_assistant_to_host_line(raw_line: &str) -> Result<AssistantToHostMessage, ParseError> {
    let value = precheck_raw(raw_line)?;
    let msg: AssistantToHostMessage = serde_json::from_value(value)
        .map_err(|e| ParseError::new(BridgeErrorCode::InvalidFrame, e.to_string()))?;
    validate_assistant_message(&msg)?;
    Ok(msg)
}

pub fn parse_host_to_assistant_line(raw_line: &str) -> Result<HostToAssistantMessage, ParseError> {
    let value = precheck_raw(raw_line)?;
    let msg: HostToAssistantMessage = serde_json::from_value(value)
        .map_err(|e| ParseError::new(BridgeErrorCode::InvalidFrame, e.to_string()))?;
    validate_host_message(&msg)?;
    Ok(msg)
}

#[cfg(test)]
#[test]
fn island_progress_accepts_bounded_details_and_legacy_frames() {
    let mut frame = serde_json::json!({
        "type": "host.progress", "bindingId": "b", "bindingGeneration": 1,
        "progressSeq": 1, "phase": "running"
    });
    assert!(parse_host_to_assistant_line(&frame.to_string()).is_ok());
    frame["planSummary"] = "检查文件".into();
    frame["toolSummary"] = "Read".into();
    frame["replySummary"] = "摘要".into();
    assert!(parse_host_to_assistant_line(&frame.to_string()).is_ok());
    frame["replySummary"] = "x".repeat(513).into();
    assert!(parse_host_to_assistant_line(&frame.to_string()).is_err());
}
