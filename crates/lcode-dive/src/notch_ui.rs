//! Dynamic Island visual layout, 60fps critically damped spring motion, soft layered shadows,
//! DPI scaling, hit-testing, and pure software rendering for LCode Dive.
//!
//! Critically damped spring motion and Dynamic Notch proportions adapted from BUADive
//! (commit ab3cfb13, The Unlicense): `crates/buadive-app/src/notch.rs`.
//! Three-state minimal idle/compact/expanded capsule aesthetics inspired by BUADive & SayHand.

use tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Stroke, Transform};

use crate::protocol::{
    AssistantMode, ProgressPhase, TakeoverPhase, TargetPreviewStatus, ThemeKind,
};
use crate::state::MinimalShellState;

pub const IDLE_W: f32 = 104.0;
pub const IDLE_H: f32 = 32.0;
pub const COMPACT_W: f32 = 336.0;
pub const COMPACT_H: f32 = 42.0;
pub const EXPANDED_W: f32 = 444.0;
pub const EXPANDED_COMPACT_H: f32 = 186.0;
pub const EXPANDED_DETAILED_H: f32 = 220.0;
pub const SHADOW_PAD: f32 = 18.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotchPlacement {
    Top,
    Bottom,
    Floating,
}

impl NotchPlacement {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "top" => Some(Self::Top),
            "bottom" => Some(Self::Bottom),
            "floating" => Some(Self::Floating),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotchDetail {
    Compact,
    Detailed,
}

impl NotchDetail {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "compact" => Some(Self::Compact),
            "detailed" => Some(Self::Detailed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IslandMode {
    Idle,
    Compact,
    Expanded,
}

/// Critically damped spring extracted from BUADive's Dynamic Notch.
#[derive(Debug, Clone, Copy, Default)]
pub struct Spring {
    pub value: f32,
    pub velocity: f32,
}

impl Spring {
    pub fn new(initial: f32) -> Self {
        Self {
            value: initial,
            velocity: 0.0,
        }
    }

    pub fn advance(&mut self, target: f32, dt: f32, reduced: bool) -> bool {
        let rate = std::f32::consts::TAU / 0.27;
        let decay = (-rate * dt).exp();
        let offset = self.value - target;
        let slope = self.velocity + rate * offset;
        self.value = target + (offset + slope * dt) * decay;
        self.velocity = (self.velocity - rate * slope * dt) * decay;
        if reduced || ((self.value - target).abs() < 0.08 && self.velocity.abs() < 0.4) {
            self.value = target;
            self.velocity = 0.0;
            return true;
        }
        false
    }
}

#[derive(Debug, Clone, Copy)]
pub struct IslandMotion {
    pub width: Spring,
    pub height: Spring,
    pub hover: Spring,
    pub pulse_phase: f32,
}

impl IslandMotion {
    pub fn new(w: f32, h: f32) -> Self {
        Self {
            width: Spring::new(w),
            height: Spring::new(h),
            hover: Spring::new(0.0),
            pulse_phase: 0.0,
        }
    }

    pub fn advance(
        &mut self,
        target_w: f32,
        target_h: f32,
        hovered: bool,
        animate_pulse: bool,
        dt: f32,
    ) -> bool {
        let w_done = self.width.advance(target_w, dt, false);
        let h_done = self.height.advance(target_h, dt, false);
        let hv_done = self
            .hover
            .advance(if hovered { 1.0 } else { 0.0 }, dt, false);
        if animate_pulse {
            self.pulse_phase = (self.pulse_phase + dt * 3.6) % std::f32::consts::TAU;
        }
        w_done && h_done && hv_done && !animate_pulse
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotchHit {
    None,
    DragBar,
    ToggleExpand,
    ModeAuto,
    ModeAsk,
    ModeLook,
    ModeAct,
    ModeLookDisabled,
    ModeActDisabled,
    PreviewTarget,
    ConfirmTarget,
    ApproveOnce,
    DenyApproval,
    OpenApproval,
    OpenComputerUseSettings,
    Mic,
    Submit,
    Stop,
    Takeover,
    OpenSession,
    OpenVoiceSettings,
    DraftBox,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn contains(&self, px: f32, py: f32) -> bool {
        px >= self.x && px <= self.x + self.w && py >= self.y && py <= self.y + self.h
    }

    fn scaled(self, scale: f32) -> Self {
        Self {
            x: self.x * scale,
            y: self.y * scale,
            w: self.w * scale,
            h: self.h * scale,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct HitRegion {
    pub hit: NotchHit,
    pub rect: Rect,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextRun {
    pub rect: Rect,
    pub text: String,
    pub color_rgb: (u8, u8, u8),
    pub font_px: f32,
    pub bold: bool,
    pub center: bool,
}

#[derive(Debug, Clone)]
pub struct NotchFrame {
    pub width: i32,
    pub height: i32,
    pub shadow_pad_px: i32,
    pub input_rect: Option<Rect>,
    pub input_bg_rgb: (u8, u8, u8),
    pub input_fg_rgb: (u8, u8, u8),
    pub pixmap: Pixmap,
    pub hits: Vec<HitRegion>,
    pub texts: Vec<TextRun>,
}

impl NotchFrame {
    pub fn hit_test(&self, x: f32, y: f32) -> NotchHit {
        for region in self.hits.iter().rev() {
            if region.rect.contains(x, y) {
                return region.hit;
            }
        }
        NotchHit::None
    }
}

#[derive(Debug, Clone, Copy)]
struct Palette {
    bg: (u8, u8, u8, u8),
    surface: (u8, u8, u8, u8),
    surface_hover: (u8, u8, u8, u8),
    border: (u8, u8, u8, u8),
    sheen: (u8, u8, u8, u8),
    fg: (u8, u8, u8),
    subtle: (u8, u8, u8),
    muted: (u8, u8, u8),
    accent: (u8, u8, u8, u8),
    danger: (u8, u8, u8, u8),
    ok: (u8, u8, u8, u8),
    warn: (u8, u8, u8, u8),
    btn_fg: (u8, u8, u8),
    shadow_rgb: (u8, u8, u8),
    shadow_alpha: f32,
}

fn palette_for(theme: ThemeKind) -> Palette {
    match theme {
        ThemeKind::Light => Palette {
            bg: (252, 252, 253, 250),
            surface: (242, 244, 247, 255),
            surface_hover: (232, 235, 240, 255),
            border: (218, 222, 230, 255),
            sheen: (255, 255, 255, 220),
            fg: (24, 27, 34),
            subtle: (96, 102, 114),
            muted: (146, 152, 164),
            accent: (28, 32, 42, 255),
            danger: (218, 52, 48, 255),
            ok: (22, 148, 78, 255),
            warn: (214, 134, 16, 255),
            btn_fg: (255, 255, 255),
            shadow_rgb: (20, 26, 38),
            shadow_alpha: 0.16,
        },
        ThemeKind::Dark | ThemeKind::System => Palette {
            bg: (17, 19, 24, 248),
            surface: (28, 31, 39, 255),
            surface_hover: (38, 42, 53, 255),
            border: (54, 59, 72, 235),
            sheen: (255, 255, 255, 28),
            fg: (244, 246, 250),
            subtle: (162, 169, 184),
            muted: (106, 113, 128),
            accent: (64, 138, 255, 255),
            danger: (232, 66, 60, 255),
            ok: (46, 204, 118, 255),
            warn: (245, 174, 44, 255),
            btn_fg: (255, 255, 255),
            shadow_rgb: (0, 0, 0),
            shadow_alpha: 0.36,
        },
    }
}

fn rounded_rect_path(rect: Rect, radius: f32) -> Option<tiny_skia::Path> {
    if rect.w <= 0.5 || rect.h <= 0.5 {
        return None;
    }
    let r = radius.min(rect.w * 0.5).min(rect.h * 0.5);
    let mut pb = PathBuilder::new();
    pb.move_to(rect.x + r, rect.y);
    pb.line_to(rect.x + rect.w - r, rect.y);
    pb.quad_to(rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + r);
    pb.line_to(rect.x + rect.w, rect.y + rect.h - r);
    pb.quad_to(
        rect.x + rect.w,
        rect.y + rect.h,
        rect.x + rect.w - r,
        rect.y + rect.h,
    );
    pb.line_to(rect.x + r, rect.y + rect.h);
    pb.quad_to(rect.x, rect.y + rect.h, rect.x, rect.y + rect.h - r);
    pb.line_to(rect.x, rect.y + r);
    pb.quad_to(rect.x, rect.y, rect.x + r, rect.y);
    pb.close();
    pb.finish()
}

fn fill_rounded(pixmap: &mut Pixmap, rect: Rect, radius: f32, rgba: (u8, u8, u8, u8)) {
    if let Some(path) = rounded_rect_path(rect, radius) {
        let mut paint = Paint::default();
        paint.set_color(Color::from_rgba8(rgba.0, rgba.1, rgba.2, rgba.3));
        paint.anti_alias = true;
        pixmap.fill_path(
            &path,
            &paint,
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }
}

fn stroke_rounded(
    pixmap: &mut Pixmap,
    rect: Rect,
    radius: f32,
    rgba: (u8, u8, u8, u8),
    width: f32,
) {
    if let Some(path) = rounded_rect_path(rect, radius) {
        let mut paint = Paint::default();
        paint.set_color(Color::from_rgba8(rgba.0, rgba.1, rgba.2, rgba.3));
        paint.anti_alias = true;
        let stroke = Stroke {
            width,
            ..Stroke::default()
        };
        pixmap.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
    }
}

fn draw_soft_shadow(pixmap: &mut Pixmap, shell: Rect, radius: f32, pal: Palette, scale: f32) {
    let layers: [(f32, f32, f32); 5] = [
        (12.0, 6.0, 0.14),
        (8.5, 4.5, 0.22),
        (5.5, 3.0, 0.30),
        (3.0, 1.8, 0.42),
        (1.2, 0.8, 0.52),
    ];
    for (spread, dy, weight) in layers {
        let alpha = ((pal.shadow_alpha * weight).clamp(0.0, 0.9) * 255.0).round() as u8;
        let s = spread * scale;
        let r = Rect {
            x: shell.x - s * 0.65,
            y: shell.y - s * 0.25 + dy * scale,
            w: shell.w + s * 1.3,
            h: shell.h + s * 1.0,
        };
        fill_rounded(
            pixmap,
            r,
            radius + s * 0.55,
            (pal.shadow_rgb.0, pal.shadow_rgb.1, pal.shadow_rgb.2, alpha),
        );
    }
}

/// 精致的 LCode 悬浮岛斜角指针徽标（纯矢量绘制，零外部图片资产依赖）。
fn draw_island_orb(
    pixmap: &mut Pixmap,
    cx: f32,
    cy: f32,
    r: f32,
    rgba: (u8, u8, u8, u8),
    pulse: f32,
) {
    let halo_r = r * (1.45 + 0.25 * pulse.sin().abs());
    let halo_alpha = (rgba.3 as f32 * (0.22 + 0.12 * pulse.sin().abs())) as u8;
    fill_rounded(
        pixmap,
        Rect {
            x: cx - halo_r,
            y: cy - halo_r,
            w: halo_r * 2.0,
            h: halo_r * 2.0,
        },
        halo_r,
        (rgba.0, rgba.1, rgba.2, halo_alpha),
    );
    fill_rounded(
        pixmap,
        Rect {
            x: cx - r,
            y: cy - r,
            w: r * 2.0,
            h: r * 2.0,
        },
        r,
        rgba,
    );
}

fn status_color(state: &MinimalShellState, pal: Palette) -> (u8, u8, u8, u8) {
    if state.cua_turn.is_some() {
        return pal.danger;
    }
    if state.active_dictation.is_some() || state.pending_approval.is_some() {
        return pal.warn;
    }
    match state.phase {
        ProgressPhase::Running => pal.accent,
        ProgressPhase::Completed | ProgressPhase::Idle => pal.ok,
        ProgressPhase::WaitingApproval | ProgressPhase::Unknown => pal.warn,
        ProgressPhase::Error | ProgressPhase::Disconnected => pal.danger,
    }
}

fn status_label(state: &MinimalShellState) -> String {
    let zh = state.is_zh();
    if let Some(to) = &state.takeover_state {
        return match to.state {
            TakeoverPhase::Stopping => {
                if zh {
                    "正在释放键鼠…".into()
                } else {
                    "Releasing input...".into()
                }
            }
            TakeoverPhase::Released => {
                if zh {
                    "已释放键鼠".into()
                } else {
                    "Input released".into()
                }
            }
            TakeoverPhase::Unknown => {
                if zh {
                    "释放未确认".into()
                } else {
                    "Release unconfirmed".into()
                }
            }
        };
    }
    if state.cua_turn.is_some() {
        return if zh {
            "正在操作电脑…".into()
        } else {
            "Acting on screen...".into()
        };
    }
    if let Some(dict) = &state.active_dictation {
        if !dict.interim_preview.is_empty() {
            return dict.interim_preview.clone();
        }
        return if zh {
            "聆听中…".into()
        } else {
            "Listening...".into()
        };
    }
    if let Some(approval) = &state.pending_approval {
        return approval.summary.clone();
    }
    if state.pending_submit_request_id.is_some() {
        return if zh {
            "正在发送…".into()
        } else {
            "Sending...".into()
        };
    }
    match state.phase {
        ProgressPhase::Running => state.step_summary.clone().unwrap_or_else(|| {
            if zh {
                "执行中…".into()
            } else {
                "Working...".into()
            }
        }),
        ProgressPhase::WaitingApproval => {
            if zh {
                "等待审批".into()
            } else {
                "Waiting approval".into()
            }
        }
        ProgressPhase::Completed => {
            if zh {
                "已完成".into()
            } else {
                "Done".into()
            }
        }
        ProgressPhase::Disconnected => {
            if zh {
                "连接已断开".into()
            } else {
                "Disconnected".into()
            }
        }
        ProgressPhase::Unknown => {
            if zh {
                "结果未知".into()
            } else {
                "Outcome unknown".into()
            }
        }
        ProgressPhase::Error => {
            if zh {
                "执行出错".into()
            } else {
                "Error".into()
            }
        }
        ProgressPhase::Idle => match state.selected_mode {
            AssistantMode::Auto => {
                if zh {
                    "智能 · 按 F8 说话或直接打字，自动识别看/做".into()
                } else {
                    "Auto · Press F8 or type naturally".into()
                }
            }
            AssistantMode::Ask => {
                if zh {
                    "问一问 · 纯文本问答".into()
                } else {
                    "Ask · Text Q&A".into()
                }
            }
            AssistantMode::Look => {
                if zh {
                    "看一看 · 只读观察指针或前台窗口".into()
                } else {
                    "Look · Read-only inspect".into()
                }
            }
            AssistantMode::Act => {
                if zh {
                    "帮我做 · 受 LCode 分级风控保护".into()
                } else {
                    "Act · Guarded automation".into()
                }
            }
        },
    }
}

fn needs_target_card(state: &MinimalShellState) -> bool {
    matches!(
        state.selected_mode,
        AssistantMode::Look | AssistantMode::Act
    ) && (!state.assistant_prefs.smooth_action_mode
        || state.selected_target.is_some()
        || state.target_preview_status == Some(TargetPreviewStatus::ProtectedField))
}

pub fn target_logical_size(
    state: &MinimalShellState,
    mode: IslandMode,
    detail: NotchDetail,
    hovered: bool,
) -> (f32, f32) {
    match mode {
        IslandMode::Idle => (
            IDLE_W + if hovered { 10.0 } else { 0.0 },
            IDLE_H + if hovered { 2.0 } else { 0.0 },
        ),
        IslandMode::Compact => (
            if state.pending_approval.is_some() && state.cua_turn.is_none() {
                412.0
            } else {
                COMPACT_W
            },
            COMPACT_H,
        ),
        IslandMode::Expanded => {
            let base = if detail == NotchDetail::Detailed {
                EXPANDED_DETAILED_H
            } else {
                EXPANDED_COMPACT_H
            };
            let extra_approval = if state.pending_approval.is_some() {
                48.0
            } else {
                0.0
            };
            let extra_target = if needs_target_card(state) { 60.0 } else { 0.0 };
            (EXPANDED_W, base + extra_approval + extra_target)
        }
    }
}

/// 兼容现有协议/UI 自动化测试的入口（100% 缩放、无额外阴影外边距）。
pub fn render_notch(
    state: &MinimalShellState,
    expanded: bool,
    detail: NotchDetail,
    waveform_bars: &[f32; 12],
) -> NotchFrame {
    let mode = if expanded {
        IslandMode::Expanded
    } else {
        IslandMode::Compact
    };
    let (w, h) = target_logical_size(state, mode, detail, false);
    let motion = IslandMotion::new(w, h);
    render_island_inner(
        state,
        mode,
        &motion,
        detail,
        waveform_bars,
        NotchHit::None,
        1.0,
        0.0,
        false,
    )
}

/// 面向 Win32 真实灵动岛窗口的完整渲染入口（带多层柔和阴影、DPI 缩放、悬停高亮与原生 IME 输入槽位）。
#[allow(clippy::too_many_arguments)]
pub fn render_island(
    state: &MinimalShellState,
    mode: IslandMode,
    motion: &IslandMotion,
    detail: NotchDetail,
    waveform_bars: &[f32; 12],
    hovered_hit: NotchHit,
    scale: f32,
    has_native_input: bool,
) -> NotchFrame {
    render_island_inner(
        state,
        mode,
        motion,
        detail,
        waveform_bars,
        hovered_hit,
        scale.clamp(1.0, 2.5),
        SHADOW_PAD,
        has_native_input,
    )
}

#[allow(clippy::too_many_arguments)]
fn render_island_inner(
    state: &MinimalShellState,
    mode: IslandMode,
    motion: &IslandMotion,
    detail: NotchDetail,
    waveform_bars: &[f32; 12],
    hovered_hit: NotchHit,
    scale: f32,
    shadow_pad_logical: f32,
    has_native_input: bool,
) -> NotchFrame {
    let zh = state.is_zh();
    let pal = palette_for(state.theme);
    let shell_w = motion.width.value.max(IDLE_W);
    let shell_h = motion.height.value.max(IDLE_H);
    let total_w_logical = shell_w + shadow_pad_logical * 2.0;
    let total_h_logical = shell_h + shadow_pad_logical * 2.0;
    let width = (total_w_logical * scale).round().max(32.0) as i32;
    let height = (total_h_logical * scale).round().max(32.0) as i32;
    let shadow_pad_px = (shadow_pad_logical * scale).round() as i32;

    let mut pixmap = Pixmap::new(width as u32, height as u32).expect("valid island pixmap");
    let mut hits = Vec::new();
    let mut texts = Vec::new();

    let ox = shadow_pad_logical;
    let oy = shadow_pad_logical;
    let shell_logical = Rect {
        x: ox,
        y: oy,
        w: shell_w,
        h: shell_h,
    };
    let shell_px = shell_logical.scaled(scale);
    let radius = match mode {
        IslandMode::Idle => (shell_h * 0.5) * scale,
        IslandMode::Compact => (shell_h * 0.5) * scale,
        IslandMode::Expanded => 18.0 * scale,
    };

    if shadow_pad_logical > 0.0 {
        draw_soft_shadow(&mut pixmap, shell_px, radius, pal, scale);
    }
    fill_rounded(&mut pixmap, shell_px, radius, pal.bg);
    stroke_rounded(&mut pixmap, shell_px, radius, pal.border, 1.1 * scale);
    // 顶部微高光内描边，提升灵动岛通透立体感
    stroke_rounded(
        &mut pixmap,
        Rect {
            x: shell_px.x + scale,
            y: shell_px.y + scale,
            w: shell_px.w - scale * 2.0,
            h: shell_px.h - scale * 2.0,
        },
        (radius - scale).max(2.0),
        pal.sheen,
        0.9 * scale,
    );

    let orb_col = status_color(state, pal);
    let push_hit = |hits: &mut Vec<HitRegion>, hit: NotchHit, r: Rect| {
        hits.push(HitRegion {
            hit,
            rect: r.scaled(scale),
        });
    };
    let push_text = |texts: &mut Vec<TextRun>,
                     r: Rect,
                     text: String,
                     color_rgb: (u8, u8, u8),
                     font_px: f32,
                     bold: bool,
                     center: bool| {
        texts.push(TextRun {
            rect: r.scaled(scale),
            text,
            color_rgb,
            font_px: font_px * scale,
            bold,
            center,
        });
    };
    let pill_bg = |hit: NotchHit, active: bool| -> (u8, u8, u8, u8) {
        if active {
            pal.accent
        } else if hovered_hit == hit {
            pal.surface_hover
        } else {
            pal.surface
        }
    };

    // 1. 静息极简灵动岛态（Idle）：顶部小药丸，几乎零遮挡，单击即丝滑展开
    if mode == IslandMode::Idle {
        push_hit(&mut hits, NotchHit::ToggleExpand, shell_logical);
        draw_island_orb(
            &mut pixmap,
            (ox + 18.0) * scale,
            (oy + shell_h * 0.5) * scale,
            4.5 * scale,
            orb_col,
            motion.pulse_phase,
        );
        push_text(
            &mut texts,
            Rect {
                x: ox + 30.0,
                y: oy + (shell_h - 18.0) * 0.5,
                w: shell_w - 40.0,
                h: 18.0,
            },
            if motion.hover.value > 0.35 {
                if zh {
                    "唤醒助手"
                } else {
                    "Ask LCode"
                }
            } else {
                "LCode"
            }
            .into(),
            pal.fg,
            12.0,
            true,
            false,
        );
        return NotchFrame {
            width,
            height,
            shadow_pad_px,
            input_rect: None,
            input_bg_rgb: (pal.surface.0, pal.surface.1, pal.surface.2),
            input_fg_rgb: pal.fg,
            pixmap,
            hits,
            texts,
        };
    }

    // 2. 紧凑胶囊态（Compact）：听写中 / AI 执行中 / 等待审批 / 电脑操作中，不挡工作区
    if mode == IslandMode::Compact {
        push_hit(&mut hits, NotchHit::ToggleExpand, shell_logical);
        draw_island_orb(
            &mut pixmap,
            (ox + 20.0) * scale,
            (oy + shell_h * 0.5) * scale,
            5.0 * scale,
            orb_col,
            motion.pulse_phase,
        );

        let inline_approval_compact = state.cua_turn.is_none() && state.pending_approval.is_some();

        let right_action = if state.cua_turn.is_some() {
            Some((
                NotchHit::Takeover,
                if zh { "接管" } else { "Takeover" },
                pal.danger,
                pal.btn_fg,
                70.0,
            ))
        } else if inline_approval_compact {
            None
        } else if state.active_dictation.is_some() {
            Some((
                NotchHit::Mic,
                if zh { "停录" } else { "Stop" },
                pal.warn,
                (20, 20, 24),
                56.0,
            ))
        } else if state.active_foreground_execution_id.is_some() {
            Some((
                NotchHit::Stop,
                if zh { "停止" } else { "Stop" },
                pal.surface_hover,
                pal.fg,
                56.0,
            ))
        } else {
            None
        };

        let right_reserved = if inline_approval_compact {
            130.0
        } else {
            right_action.map_or(18.0, |a| a.4 + 22.0)
        };
        let wave_reserved = if state.active_dictation.is_some() {
            68.0
        } else {
            0.0
        };
        push_text(
            &mut texts,
            Rect {
                x: ox + 36.0,
                y: oy + (shell_h - 20.0) * 0.5,
                w: (shell_w - 42.0 - right_reserved - wave_reserved).max(70.0),
                h: 20.0,
            },
            status_label(state),
            pal.fg,
            13.0,
            true,
            false,
        );

        if state.active_dictation.is_some() {
            let wave_x0 = ox + shell_w - right_reserved - wave_reserved + 4.0;
            for (idx, &lvl) in waveform_bars.iter().take(10).enumerate() {
                let bar_h = (4.0 + lvl.clamp(0.0, 1.0) * 16.0).min(20.0);
                let bar = Rect {
                    x: wave_x0 + idx as f32 * 5.8,
                    y: oy + (shell_h - bar_h) * 0.5,
                    w: 3.2,
                    h: bar_h,
                };
                fill_rounded(&mut pixmap, bar.scaled(scale), 1.6 * scale, pal.warn);
            }
        }

        if inline_approval_compact {
            let deny_btn = Rect {
                x: ox + shell_w - 124.0,
                y: oy + (shell_h - 26.0) * 0.5,
                w: 54.0,
                h: 26.0,
            };
            fill_rounded(
                &mut pixmap,
                deny_btn.scaled(scale),
                13.0 * scale,
                pill_bg(NotchHit::DenyApproval, false),
            );
            push_hit(&mut hits, NotchHit::DenyApproval, deny_btn);
            push_text(
                &mut texts,
                deny_btn,
                if zh { "拒绝" } else { "Deny" }.into(),
                pal.fg,
                11.5,
                true,
                true,
            );
            let ok_btn = Rect {
                x: ox + shell_w - 64.0,
                y: oy + (shell_h - 26.0) * 0.5,
                w: 56.0,
                h: 26.0,
            };
            fill_rounded(&mut pixmap, ok_btn.scaled(scale), 13.0 * scale, pal.warn);
            push_hit(&mut hits, NotchHit::ApproveOnce, ok_btn);
            push_text(
                &mut texts,
                ok_btn,
                if zh { "允许" } else { "Allow" }.into(),
                (20, 20, 24),
                11.5,
                true,
                true,
            );
        } else if let Some((hit, label, bg, fg, bw)) = right_action {
            let btn = Rect {
                x: ox + shell_w - bw - 8.0,
                y: oy + (shell_h - 26.0) * 0.5,
                w: bw,
                h: 26.0,
            };
            fill_rounded(&mut pixmap, btn.scaled(scale), 13.0 * scale, bg);
            push_hit(&mut hits, hit, btn);
            push_text(&mut texts, btn, label.into(), fg, 12.0, true, true);
        }

        return NotchFrame {
            width,
            height,
            shadow_pad_px,
            input_rect: None,
            input_bg_rgb: (pal.surface.0, pal.surface.1, pal.surface.2),
            input_fg_rgb: pal.fg,
            pixmap,
            hits,
            texts,
        };
    }

    // 3. 展开态（Expanded）：精炼顶栏 + 分段模式胶囊 + 按需审批/目标条 + 原生中文 IME 输入槽 + 极简底栏
    let header_rect = Rect {
        x: ox + 4.0,
        y: oy + 4.0,
        w: shell_w - 8.0,
        h: 32.0,
    };
    push_hit(&mut hits, NotchHit::DragBar, header_rect);
    draw_island_orb(
        &mut pixmap,
        (ox + 20.0) * scale,
        (oy + 20.0) * scale,
        4.5 * scale,
        orb_col,
        motion.pulse_phase,
    );

    let title_label = match (&state.workspace_display_name, &state.session_display_name) {
        (Some(w), Some(s)) if s != "Current session" => format!("{w} · {s}"),
        (Some(w), _) => w.clone(),
        _ => "LCode".into(),
    };
    push_text(
        &mut texts,
        Rect {
            x: ox + 32.0,
            y: oy + 11.0,
            w: 122.0,
            h: 18.0,
        },
        title_label,
        pal.fg,
        12.5,
        true,
        false,
    );

    // 四段式模式胶囊（智能 / 问 / 看 / 做）—— 禁用态也允许点击并明确反馈原因
    let seg_bg = Rect {
        x: ox + 158.0,
        y: oy + 8.0,
        w: 170.0,
        h: 24.0,
    };
    fill_rounded(&mut pixmap, seg_bg.scaled(scale), 12.0 * scale, pal.surface);
    let modes: [(AssistantMode, NotchHit, NotchHit, &str, &str); 4] = [
        (
            AssistantMode::Auto,
            NotchHit::ModeAuto,
            NotchHit::ModeAuto,
            "智能",
            "Auto",
        ),
        (
            AssistantMode::Ask,
            NotchHit::ModeAsk,
            NotchHit::ModeAsk,
            "问",
            "Ask",
        ),
        (
            AssistantMode::Look,
            NotchHit::ModeLook,
            NotchHit::ModeLookDisabled,
            "看",
            "Look",
        ),
        (
            AssistantMode::Act,
            NotchHit::ModeAct,
            NotchHit::ModeActDisabled,
            "做",
            "Act",
        ),
    ];
    for (idx, (m, hit_ok, hit_dis, l_zh, l_en)) in modes.iter().enumerate() {
        let allowed = state.mode_allowed(*m);
        let active = state.selected_mode == *m;
        let pill = Rect {
            x: seg_bg.x + 2.0 + idx as f32 * 41.5,
            y: seg_bg.y + 2.0,
            w: 40.5,
            h: 20.0,
        };
        let hit_kind = if allowed { *hit_ok } else { *hit_dis };
        if active || hovered_hit == hit_kind {
            fill_rounded(
                &mut pixmap,
                pill.scaled(scale),
                10.0 * scale,
                if active {
                    pal.accent
                } else {
                    pal.surface_hover
                },
            );
        }
        push_hit(&mut hits, hit_kind, pill);
        push_text(
            &mut texts,
            pill,
            if zh { *l_zh } else { *l_en }.into(),
            if active {
                pal.btn_fg
            } else if allowed {
                pal.fg
            } else {
                pal.muted
            },
            11.5,
            active,
            true,
        );
    }

    let open_btn = Rect {
        x: ox + shell_w - 104.0,
        y: oy + 8.0,
        w: 62.0,
        h: 24.0,
    };
    fill_rounded(
        &mut pixmap,
        open_btn.scaled(scale),
        12.0 * scale,
        pill_bg(NotchHit::OpenSession, false),
    );
    push_hit(&mut hits, NotchHit::OpenSession, open_btn);
    push_text(
        &mut texts,
        open_btn,
        if zh { "主窗口" } else { "LCode" }.into(),
        pal.subtle,
        11.0,
        false,
        true,
    );

    let collapse_btn = Rect {
        x: ox + shell_w - 36.0,
        y: oy + 8.0,
        w: 24.0,
        h: 24.0,
    };
    fill_rounded(
        &mut pixmap,
        collapse_btn.scaled(scale),
        12.0 * scale,
        pill_bg(NotchHit::ToggleExpand, false),
    );
    push_hit(&mut hits, NotchHit::ToggleExpand, collapse_btn);
    push_text(
        &mut texts,
        collapse_btn,
        "–".into(),
        pal.subtle,
        13.0,
        true,
        true,
    );

    let mut cursor_y = oy + 40.0;

    // 精简状态/错误/声纹行（含不可用模式点击后的一键前往电脑控制设置）
    let notice_text = state
        .last_dictation_error
        .clone()
        .or_else(|| state.last_status_notice.clone())
        .unwrap_or_else(|| status_label(state));
    let show_cua_link = state.last_status_notice.is_some()
        && !state.mode_allowed(AssistantMode::Act)
        && state.pending_approval.is_none();
    let status_w = if state.active_dictation.is_some() {
        shell_w - 104.0
    } else if show_cua_link {
        shell_w - 110.0
    } else {
        shell_w - 28.0
    };
    let status_color_rgb =
        if state.last_dictation_error.is_some() || state.last_status_notice.is_some() {
            (pal.warn.0, pal.warn.1, pal.warn.2)
        } else {
            pal.subtle
        };
    push_text(
        &mut texts,
        Rect {
            x: ox + 14.0,
            y: cursor_y,
            w: status_w.max(120.0),
            h: 18.0,
        },
        notice_text,
        status_color_rgb,
        11.5,
        false,
        false,
    );
    if show_cua_link {
        let link_btn = Rect {
            x: ox + shell_w - 92.0,
            y: cursor_y - 1.0,
            w: 78.0,
            h: 20.0,
        };
        fill_rounded(
            &mut pixmap,
            link_btn.scaled(scale),
            10.0 * scale,
            pill_bg(NotchHit::OpenComputerUseSettings, false),
        );
        push_hit(&mut hits, NotchHit::OpenComputerUseSettings, link_btn);
        push_text(
            &mut texts,
            link_btn,
            if zh {
                "电脑控制设置"
            } else {
                "CUA Settings"
            }
            .into(),
            (pal.warn.0, pal.warn.1, pal.warn.2),
            10.5,
            true,
            true,
        );
    } else if state.active_dictation.is_some() {
        for (idx, &lvl) in waveform_bars.iter().enumerate() {
            let bar_h = (3.5 + lvl.clamp(0.0, 1.0) * 12.5).min(16.0);
            let bar = Rect {
                x: ox + shell_w - 90.0 + idx as f32 * 6.2,
                y: cursor_y + 9.0 - bar_h * 0.5,
                w: 3.0,
                h: bar_h,
            };
            fill_rounded(&mut pixmap, bar.scaled(scale), 1.5 * scale, pal.warn);
        }
    }
    cursor_y += 22.0;

    // 内联审批确认卡（支持单次允许/拒绝，同时保留跳转 LCode 详情）
    if let Some(approval) = &state.pending_approval {
        let card = Rect {
            x: ox + 14.0,
            y: cursor_y,
            w: shell_w - 28.0,
            h: 42.0,
        };
        fill_rounded(&mut pixmap, card.scaled(scale), 11.0 * scale, pal.surface);
        stroke_rounded(
            &mut pixmap,
            card.scaled(scale),
            11.0 * scale,
            pal.warn,
            1.1 * scale,
        );
        push_text(
            &mut texts,
            Rect {
                x: card.x + 10.0,
                y: card.y + 4.0,
                w: card.w - 188.0,
                h: 16.0,
            },
            format!(
                "{} · {}",
                if zh { "确认操作" } else { "Approval" },
                approval.scope_display_name
            ),
            (pal.warn.0, pal.warn.1, pal.warn.2),
            11.0,
            true,
            false,
        );
        push_text(
            &mut texts,
            Rect {
                x: card.x + 10.0,
                y: card.y + 21.0,
                w: card.w - 188.0,
                h: 17.0,
            },
            approval.summary.clone(),
            pal.fg,
            11.0,
            false,
            false,
        );
        let detail_btn = Rect {
            x: card.x + card.w - 178.0,
            y: card.y + 8.0,
            w: 46.0,
            h: 26.0,
        };
        fill_rounded(
            &mut pixmap,
            detail_btn.scaled(scale),
            13.0 * scale,
            pill_bg(NotchHit::OpenApproval, false),
        );
        push_hit(&mut hits, NotchHit::OpenApproval, detail_btn);
        push_text(
            &mut texts,
            detail_btn,
            if zh { "详情" } else { "View" }.into(),
            pal.subtle,
            10.5,
            false,
            true,
        );
        let deny_btn = Rect {
            x: card.x + card.w - 128.0,
            y: card.y + 8.0,
            w: 50.0,
            h: 26.0,
        };
        fill_rounded(
            &mut pixmap,
            deny_btn.scaled(scale),
            13.0 * scale,
            pill_bg(NotchHit::DenyApproval, false),
        );
        push_hit(&mut hits, NotchHit::DenyApproval, deny_btn);
        push_text(
            &mut texts,
            deny_btn,
            if zh { "拒绝" } else { "Deny" }.into(),
            pal.fg,
            11.0,
            true,
            true,
        );
        let allow_btn = Rect {
            x: card.x + card.w - 74.0,
            y: card.y + 8.0,
            w: 66.0,
            h: 26.0,
        };
        fill_rounded(&mut pixmap, allow_btn.scaled(scale), 13.0 * scale, pal.warn);
        push_hit(&mut hits, NotchHit::ApproveOnce, allow_btn);
        push_text(
            &mut texts,
            allow_btn,
            if zh { "允许一次" } else { "Allow" }.into(),
            (20, 20, 24),
            11.0,
            true,
            true,
        );
        cursor_y += 48.0;
    }

    // 目标确认条（严格模式或命中密码/手动预览时显示，顺滑模式零多余占高）
    if needs_target_card(state) {
        let card = Rect {
            x: ox + 14.0,
            y: cursor_y,
            w: shell_w - 28.0,
            h: 54.0,
        };
        fill_rounded(&mut pixmap, card.scaled(scale), 11.0 * scale, pal.surface);
        let is_protected = state.target_preview_status == Some(TargetPreviewStatus::ProtectedField)
            || state
                .selected_target
                .as_ref()
                .is_some_and(|t| t.protected_field);
        let border_col = if is_protected {
            pal.danger
        } else if state.target_confirmed {
            pal.ok
        } else {
            pal.border
        };
        stroke_rounded(
            &mut pixmap,
            card.scaled(scale),
            11.0 * scale,
            border_col,
            1.1 * scale,
        );
        let (headline, subline) = if is_protected {
            (
                if zh {
                    "已拒绝密码或受保护控件"
                } else {
                    "Protected field refused"
                }
                .to_string(),
                if zh {
                    "零密码读取与零整屏回退，请重选其他窗口"
                } else {
                    "No password read or full-screen fallback"
                }
                .to_string(),
            )
        } else if let Some(t) = &state.selected_target {
            (
                format!(
                    "{}{}",
                    t.scope_summary,
                    if state.target_confirmed { " ✓" } else { "" }
                ),
                t.data_sent_to_model_summary.clone(),
            )
        } else {
            (
                if zh {
                    "预览并确认目标窗口"
                } else {
                    "Preview & confirm target window"
                }
                .to_string(),
                if zh {
                    "点击「预览」自动锁定最近前台窗口"
                } else {
                    "Click Preview to pick target window"
                }
                .to_string(),
            )
        };
        push_text(
            &mut texts,
            Rect {
                x: card.x + 10.0,
                y: card.y + 6.0,
                w: card.w - 138.0,
                h: 17.0,
            },
            headline,
            if is_protected {
                (pal.danger.0, pal.danger.1, pal.danger.2)
            } else {
                pal.fg
            },
            11.5,
            true,
            false,
        );
        push_text(
            &mut texts,
            Rect {
                x: card.x + 10.0,
                y: card.y + 25.0,
                w: card.w - 138.0,
                h: 24.0,
            },
            subline,
            pal.subtle,
            10.5,
            false,
            false,
        );
        let prev_btn = Rect {
            x: card.x + card.w - 124.0,
            y: card.y + 14.0,
            w: 56.0,
            h: 26.0,
        };
        fill_rounded(
            &mut pixmap,
            prev_btn.scaled(scale),
            13.0 * scale,
            if hovered_hit == NotchHit::PreviewTarget {
                pal.surface_hover
            } else {
                pal.bg
            },
        );
        stroke_rounded(
            &mut pixmap,
            prev_btn.scaled(scale),
            13.0 * scale,
            pal.border,
            1.0 * scale,
        );
        push_hit(&mut hits, NotchHit::PreviewTarget, prev_btn);
        push_text(
            &mut texts,
            prev_btn,
            if state.selected_target.is_some() {
                if zh {
                    "换窗"
                } else {
                    "Next"
                }
            } else if zh {
                "预览"
            } else {
                "Pick"
            }
            .into(),
            pal.fg,
            11.0,
            false,
            true,
        );

        let can_confirm = !is_protected
            && state.selected_target.is_some()
            && state.target_preview_status == Some(TargetPreviewStatus::Ready);
        let conf_btn = Rect {
            x: card.x + card.w - 64.0,
            y: card.y + 14.0,
            w: 56.0,
            h: 26.0,
        };
        fill_rounded(
            &mut pixmap,
            conf_btn.scaled(scale),
            13.0 * scale,
            if state.target_confirmed {
                pal.ok
            } else if can_confirm {
                pal.accent
            } else {
                pal.bg
            },
        );
        if can_confirm && !state.target_confirmed {
            push_hit(&mut hits, NotchHit::ConfirmTarget, conf_btn);
        }
        push_text(
            &mut texts,
            conf_btn,
            if state.target_confirmed {
                if zh {
                    "已确认"
                } else {
                    "OK"
                }
            } else if zh {
                "确认"
            } else {
                "Confirm"
            }
            .into(),
            if can_confirm || state.target_confirmed {
                pal.btn_fg
            } else {
                pal.muted
            },
            11.0,
            true,
            true,
        );
        cursor_y += 60.0;
    }

    // 原生输入框槽位（Windows 下叠加无边框原生 EDIT，完整支持中文 IME）
    let draft_h = if detail == NotchDetail::Detailed {
        64.0
    } else {
        52.0
    };
    let draft_rect = Rect {
        x: ox + 14.0,
        y: cursor_y,
        w: shell_w - 28.0,
        h: draft_h,
    };
    fill_rounded(
        &mut pixmap,
        draft_rect.scaled(scale),
        12.0 * scale,
        pal.surface,
    );
    stroke_rounded(
        &mut pixmap,
        draft_rect.scaled(scale),
        12.0 * scale,
        pal.border,
        1.0 * scale,
    );
    push_hit(&mut hits, NotchHit::DraftBox, draft_rect);

    let inner_input = Rect {
        x: draft_rect.x + 10.0,
        y: draft_rect.y + 8.0,
        w: draft_rect.w - 20.0,
        h: draft_rect.h - 16.0,
    };
    let input_rect = Some(inner_input.scaled(scale));

    if !has_native_input || state.draft_text.is_empty() {
        let draft_display = if state.draft_text.is_empty() {
            match state.selected_mode {
                AssistantMode::Auto => {
                    if zh {
                        "按 F8 直接说，或输入指令（如“打开计算器” / “这是什么”）…"
                    } else {
                        "Press F8 to speak, or type a command..."
                    }
                }
                AssistantMode::Ask => {
                    if zh {
                        "直接打字（支持中文输入法）或点麦克风说话…"
                    } else {
                        "Type or dictate a question..."
                    }
                }
                AssistantMode::Look => {
                    if zh {
                        "说明想看的内容（支持直接指着按钮提问）…"
                    } else {
                        "Describe what you want to inspect..."
                    }
                }
                AssistantMode::Act => {
                    if zh {
                        "说出想让 LCode 帮你做的事…"
                    } else {
                        "Describe what LCode should do..."
                    }
                }
            }
            .to_string()
        } else {
            state.draft_text.clone()
        };
        if !has_native_input {
            push_text(
                &mut texts,
                inner_input,
                draft_display,
                if state.draft_text.is_empty() {
                    pal.muted
                } else {
                    pal.fg
                },
                13.0,
                false,
                false,
            );
        }
    }

    if detail == NotchDetail::Detailed {
        let model_name = state.model_display_name.as_deref().unwrap_or(if zh {
            "当前会话模型"
        } else {
            "Session model"
        });
        let voice_label = match &state.voice_summary {
            Some(v) if v.enabled && v.available => v
                .primary_channel_label
                .clone()
                .unwrap_or_else(|| if zh { "语音就绪" } else { "Voice ready" }.into()),
            _ => if zh { "语音未配置" } else { "Voice off" }.into(),
        };
        push_text(
            &mut texts,
            Rect {
                x: ox + 16.0,
                y: draft_rect.y + draft_rect.h + 5.0,
                w: shell_w - 32.0,
                h: 16.0,
            },
            format!("{model_name} · {voice_label}"),
            pal.muted,
            10.5,
            false,
            false,
        );
    }

    // 底部操作条（左：语音听写/配置；中：按需停止或红色接管；右：主发送圆角钮）
    let bar_y = oy + shell_h - 40.0;
    let voice_ready = state
        .voice_summary
        .as_ref()
        .is_some_and(|v| v.enabled && v.available);
    let mic_hit = if voice_ready || state.active_dictation.is_some() {
        NotchHit::Mic
    } else {
        NotchHit::OpenVoiceSettings
    };
    let mic_btn = Rect {
        x: ox + 14.0,
        y: bar_y,
        w: 88.0,
        h: 28.0,
    };
    let mic_bg = if state.active_dictation.is_some() {
        pal.warn
    } else {
        pill_bg(mic_hit, false)
    };
    fill_rounded(&mut pixmap, mic_btn.scaled(scale), 14.0 * scale, mic_bg);
    push_hit(&mut hits, mic_hit, mic_btn);
    push_text(
        &mut texts,
        mic_btn,
        if state.active_dictation.is_some() {
            if zh {
                "停录"
            } else {
                "Stop mic"
            }
        } else if voice_ready {
            if zh {
                "语音听写"
            } else {
                "Speak"
            }
        } else if zh {
            "配置语音"
        } else {
            "Voice"
        }
        .into(),
        if state.active_dictation.is_some() {
            (20, 20, 24)
        } else {
            pal.fg
        },
        12.0,
        true,
        true,
    );

    if state.cua_turn.is_some() {
        let to_btn = Rect {
            x: ox + 110.0,
            y: bar_y,
            w: 96.0,
            h: 28.0,
        };
        fill_rounded(&mut pixmap, to_btn.scaled(scale), 14.0 * scale, pal.danger);
        push_hit(&mut hits, NotchHit::Takeover, to_btn);
        push_text(
            &mut texts,
            to_btn,
            if zh { "接管电脑" } else { "Take over" }.into(),
            pal.btn_fg,
            12.0,
            true,
            true,
        );
    } else if state.active_foreground_execution_id.is_some() {
        let stop_btn = Rect {
            x: ox + 110.0,
            y: bar_y,
            w: 72.0,
            h: 28.0,
        };
        fill_rounded(
            &mut pixmap,
            stop_btn.scaled(scale),
            14.0 * scale,
            pill_bg(NotchHit::Stop, false),
        );
        push_hit(&mut hits, NotchHit::Stop, stop_btn);
        push_text(
            &mut texts,
            stop_btn,
            if zh { "停止" } else { "Stop" }.into(),
            pal.fg,
            12.0,
            true,
            true,
        );
    }

    let submit_btn = Rect {
        x: ox + shell_w - 94.0,
        y: bar_y,
        w: 80.0,
        h: 28.0,
    };
    fill_rounded(
        &mut pixmap,
        submit_btn.scaled(scale),
        14.0 * scale,
        pal.accent,
    );
    push_hit(&mut hits, NotchHit::Submit, submit_btn);
    push_text(
        &mut texts,
        submit_btn,
        if state.pending_submit_request_id.is_some() {
            if zh {
                "发送中…"
            } else {
                "Sending"
            }
        } else if zh {
            "发送"
        } else {
            "Send"
        }
        .into(),
        pal.btn_fg,
        12.0,
        true,
        true,
    );

    NotchFrame {
        width,
        height,
        shadow_pad_px,
        input_rect,
        input_bg_rgb: (pal.surface.0, pal.surface.1, pal.surface.2),
        input_fg_rgb: pal.fg,
        pixmap,
        hits,
        texts,
    }
}
