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

mod orb;
mod voice;

pub const IDLE_W: f32 = 48.0;
pub const IDLE_H: f32 = 48.0;
pub const COMPACT_W: f32 = 344.0;
pub const COMPACT_H: f32 = 56.0;
pub const EXPANDED_W: f32 = 444.0;
pub const EXPANDED_COMPACT_H: f32 = 272.0;
pub const EXPANDED_DETAILED_H: f32 = 306.0;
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
        ProgressPhase::Idle => {
            if zh {
                "点击小球说话".into()
            } else {
                "Tap the orb to speak".into()
            }
        }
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
        IslandMode::Idle => (if hovered { 168. } else { IDLE_W }, IDLE_H),
        IslandMode::Compact => (voice::compact_width(state), COMPACT_H),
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
    // 弹簧过渡时禁止把终态的确认、发送等按钮画到尚未展开的区域。
    let ready = match mode {
        IslandMode::Idle => true,
        IslandMode::Compact => {
            shell_w + 1. >= voice::compact_width(state) && shell_h + 1. >= COMPACT_H
        }
        IslandMode::Expanded => {
            shell_w + 1. >= EXPANDED_W
                && shell_h + 1. >= target_logical_size(state, mode, detail, false).1
        }
    };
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

    let mut surface = voice::Surface {
        pixels: &mut pixmap,
        hits: &mut hits,
        texts: &mut texts,
        palette: pal,
        scale,
        hover: hovered_hit,
        phase: motion.pulse_phase,
    };
    if !ready || mode != IslandMode::Expanded {
        if !ready && shell_w >= 246. && voice::listening(state) {
            // 录音中切换形态也能立即停止。发送与审批按钮只会在面板稳定后出现。
            surface.compact(state, shell_logical, waveform_bars, false);
        } else if !ready {
            // 过渡帧只显示徽标，不能将尚在移动的操作误识别为开始录音。
            orb::draw(
                &mut pixmap,
                (ox + shell_w / 2.) * scale,
                (oy + shell_h / 2.) * scale,
                21.5 * scale,
                pal,
                None,
            );
        } else if mode == IslandMode::Idle {
            surface.idle(shell_logical, zh);
        } else {
            surface.compact(state, shell_logical, waveform_bars, true);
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
    surface.expanded(state, shell_logical, waveform_bars);
    let show_cua_link = state.last_status_notice.is_some()
        && !state.mode_allowed(AssistantMode::Act)
        && state.pending_approval.is_none();
    let mode_y = oy + 138.;
    let title_label = match (&state.workspace_display_name, &state.session_display_name) {
        (Some(w), Some(s)) if s != "Current session" => format!("{w} · {s}"),
        (Some(w), _) => w.clone(),
        _ => "LCode".into(),
    };
    let context_rect = Rect {
        x: ox + 194.,
        y: mode_y,
        w: shell_w - 208.,
        h: 26.,
    };
    if show_cua_link {
        push_hit(&mut hits, NotchHit::OpenComputerUseSettings, context_rect);
        push_text(
            &mut texts,
            context_rect,
            if zh {
                "打开电脑控制设置 ↗"
            } else {
                "Computer Use settings ↗"
            }
            .into(),
            pal.fg,
            12.,
            true,
            false,
        );
    } else {
        push_text(
            &mut texts,
            context_rect,
            title_label,
            pal.subtle,
            12.,
            false,
            false,
        );
    }
    // 四段式模式胶囊（智能 / 问 / 看 / 做）—— 禁用态也允许点击并明确反馈原因
    let seg_bg = Rect {
        x: ox + 14.0,
        y: mode_y,
        w: 170.0,
        h: 26.0,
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
            h: 22.0,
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

    let mut cursor_y = oy + 172.;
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

    let live = voice::listening(state);
    if !has_native_input {
        let draft_display = if state.draft_text.is_empty() {
            match state.selected_mode {
                _ if live && state.continuous_listening => {
                    if zh {
                        "可以继续说，也可以打字补充…"
                    } else {
                        "Keep speaking or type a follow-up…"
                    }
                }
                AssistantMode::Auto => {
                    if zh {
                        "输入指令，例如「打开计算器」…"
                    } else {
                        "Type a command, e.g. “Open Calculator”…"
                    }
                }
                AssistantMode::Ask => {
                    if zh {
                        "输入想问的问题…"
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
        push_text(
            &mut texts,
            inner_input,
            draft_display,
            if state.draft_text.is_empty() {
                pal.subtle
            } else {
                pal.fg
            },
            13.0,
            false,
            false,
        );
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
    let mic_hit = if voice_ready || live {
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
    let mic_bg = if live {
        pal.warn
    } else {
        pill_bg(mic_hit, false)
    };
    fill_rounded(&mut pixmap, mic_btn.scaled(scale), 14.0 * scale, mic_bg);
    push_hit(&mut hits, mic_hit, mic_btn);
    push_text(
        &mut texts,
        mic_btn,
        match (
            live,
            voice_ready,
            state.assistant_prefs.voice_auto_submit || state.continuous_listening,
            zh,
        ) {
            (true, _, true, true) => "结束语音",
            (true, _, true, false) => "End voice",
            (true, _, false, true) => "结束听写",
            (true, _, false, false) => "End dictation",
            (_, true, true, true) => "开始语音",
            (_, true, true, false) => "Speak",
            (_, true, false, true) => "语音听写",
            (_, true, false, false) => "Dictate",
            (_, _, _, true) => "配置语音",
            _ => "Voice setup",
        }
        .into(),
        if live { (20, 20, 24) } else { pal.fg },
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
