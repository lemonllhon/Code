//! Dynamic Island visual layout, 60fps critically damped spring motion, soft layered shadows,
//! DPI scaling, hit-testing, and pure software rendering for LCode Dive.
//!
//! Critically damped spring motion and Dynamic Notch proportions adapted from BUADive
//! (commit ab3cfb13, The Unlicense): `crates/buadive-app/src/notch.rs`.
//! Three-state minimal idle/compact/expanded capsule aesthetics inspired by BUADive & SayHand.

use tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Stroke, Transform};

use crate::protocol::{
    AssistantMode, ProgressPhase, TakeoverPhase, TargetPreviewStatus, ThemeKind, ThemeTokens,
};
use crate::state::MinimalShellState;

mod model_picker;
mod orb;
mod reply_view;
mod voice;

pub const IDLE_W: f32 = 48.0;
pub const IDLE_H: f32 = 48.0;
pub const COMPACT_W: f32 = 344.0;
pub const COMPACT_H: f32 = 56.0;
pub const EXPANDED_W: f32 = 432.0;
pub const EXPANDED_COMPACT_H: f32 = 156.0;
pub const EXPANDED_DETAILED_H: f32 = 176.0;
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
    IslandBody,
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
    NewSession,
    ToggleModelPicker,
    SelectModelDefault,
    SelectModelItem(usize),
    ModelProviderPrev,
    ModelProviderNext,
    ModelVisionToggle,
    ModelPickerScrollUp,
    ModelPickerScrollDown,
    ReplyScrollUp,
    ReplyScrollDown,
    ToggleReplyExpand,
    OpenModelSettings,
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

fn parse_hex_rgb(raw: &str) -> Option<(u8, u8, u8)> {
    let s = raw.trim().strip_prefix('#')?;
    if s.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some((r, g, b))
}

fn palette_from_tokens(tokens: &ThemeTokens) -> Option<Palette> {
    let bg = parse_hex_rgb(&tokens.bg)?;
    let surface = parse_hex_rgb(&tokens.surface)?;
    let surface_hover = parse_hex_rgb(&tokens.surface_hover)?;
    let border = parse_hex_rgb(&tokens.border)?;
    let fg = parse_hex_rgb(&tokens.fg)?;
    let subtle = parse_hex_rgb(&tokens.subtle)?;
    let muted = parse_hex_rgb(&tokens.muted)?;
    let accent = parse_hex_rgb(&tokens.accent)?;
    let btn_fg = parse_hex_rgb(&tokens.btn_fg)?;
    let is_light = (0.299 * bg.0 as f32 + 0.587 * bg.1 as f32 + 0.114 * bg.2 as f32) > 128.0;
    Some(Palette {
        bg: (bg.0, bg.1, bg.2, if is_light { 250 } else { 248 }),
        surface: (surface.0, surface.1, surface.2, 255),
        surface_hover: (surface_hover.0, surface_hover.1, surface_hover.2, 255),
        border: (
            border.0,
            border.1,
            border.2,
            if is_light { 255 } else { 235 },
        ),
        sheen: if is_light {
            (255, 255, 255, 200)
        } else {
            (255, 255, 255, 24)
        },
        fg,
        subtle,
        muted,
        accent: (accent.0, accent.1, accent.2, 255),
        danger: if is_light {
            (218, 52, 48, 255)
        } else {
            (232, 66, 60, 255)
        },
        ok: if is_light {
            (22, 148, 78, 255)
        } else {
            (46, 204, 118, 255)
        },
        warn: if is_light {
            (214, 134, 16, 255)
        } else {
            (245, 174, 44, 255)
        },
        btn_fg,
        shadow_rgb: if is_light { (20, 24, 34) } else { (0, 0, 0) },
        shadow_alpha: if is_light { 0.14 } else { 0.38 },
    })
}

fn palette_for_state(state: &MinimalShellState) -> Palette {
    state
        .theme_tokens
        .as_ref()
        .and_then(palette_from_tokens)
        .unwrap_or_else(|| palette_for(state.theme))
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
                "点击麦克风说话".into()
            } else {
                "Tap the mic to speak".into()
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

fn show_cua_settings_link(state: &MinimalShellState) -> bool {
    state.last_status_notice.is_some()
        && !state.mode_allowed(AssistantMode::Act)
        && state.pending_approval.is_none()
}

pub fn reply_scroll_bounds(state: &MinimalShellState) -> (usize, usize) {
    reply_view::scroll_bounds(state)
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
            let extra_progress = reply_view::extra_height(state);
            let extra_notice = if show_cua_settings_link(state) {
                24.0
            } else {
                0.0
            };
            let extra_approval = if state.pending_approval.is_some() {
                48.0
            } else {
                0.0
            };
            let extra_target = if needs_target_card(state) { 60.0 } else { 0.0 };
            let extra_picker = model_picker::picker_height(state);
            (
                EXPANDED_W,
                base + extra_progress + extra_notice + extra_approval + extra_target + extra_picker,
            )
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
    let pal = palette_for_state(state);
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
    let extra_picker = model_picker::picker_height(state);
    let expanded_base_h =
        target_logical_size(state, IslandMode::Expanded, detail, false).1 - extra_picker;
    // 弹簧过渡时禁止把终态的确认、发送等按钮画到尚未展开的区域。
    // 展开态开关模型菜单或回复流式增高/展开全部时只平滑改变高度，不闪回折叠圆球。
    let ready = match mode {
        IslandMode::Idle => true,
        IslandMode::Compact => {
            shell_w + 1. >= voice::compact_width(state) && shell_h + 1. >= COMPACT_H
        }
        IslandMode::Expanded => shell_w + 1. >= EXPANDED_W && shell_h + 1. >= EXPANDED_COMPACT_H,
    };
    let radius = match mode {
        IslandMode::Idle => (shell_h * 0.5) * scale,
        IslandMode::Compact => (shell_h * 0.5) * scale,
        IslandMode::Expanded => 22.0 * scale,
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
    let mut cursor_y = surface.expanded(state, shell_logical, waveform_bars);
    if show_cua_settings_link(state) {
        let link_rect = Rect {
            x: ox + 16.,
            y: cursor_y - 2.,
            w: shell_w - 32.,
            h: 20.,
        };
        push_hit(&mut hits, NotchHit::OpenComputerUseSettings, link_rect);
        push_text(
            &mut texts,
            link_rect,
            if zh {
                "打开电脑控制设置 ↗"
            } else {
                "Computer Use settings ↗"
            }
            .into(),
            pal.fg,
            11.5,
            true,
            false,
        );
        cursor_y += 24.;
    }
    let is_light_shell =
        (0.299 * pal.bg.0 as f32 + 0.587 * pal.bg.1 as f32 + 0.114 * pal.bg.2 as f32) > 128.0;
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
        let warn_text = if is_light_shell {
            (168, 92, 8)
        } else {
            (pal.warn.0, pal.warn.1, pal.warn.2)
        };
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
            warn_text,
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

    // 一体化 Composer（浅色/暖米纸用纯白内底，深色用深沉底色，与面板和次级按钮拉开层次）
    let composer_bg = if is_light_shell {
        (255, 255, 255, 255)
    } else {
        (
            pal.bg.0.saturating_sub(6),
            pal.bg.1.saturating_sub(6),
            pal.bg.2.saturating_sub(7),
            255,
        )
    };
    let composer_bottom = oy + expanded_base_h.min(shell_h) - 14.0;
    let composer_h = (composer_bottom - cursor_y).max(82.0);
    let draft_rect = Rect {
        x: ox + 14.0,
        y: cursor_y,
        w: shell_w - 28.0,
        h: composer_h,
    };
    fill_rounded(
        &mut pixmap,
        draft_rect.scaled(scale),
        16.0 * scale,
        composer_bg,
    );
    stroke_rounded(
        &mut pixmap,
        draft_rect.scaled(scale),
        16.0 * scale,
        pal.border,
        1.0 * scale,
    );
    push_hit(&mut hits, NotchHit::DraftBox, draft_rect);

    let bar_h = 30.0;
    let bar_y = draft_rect.y + draft_rect.h - bar_h - 8.0;
    let inner_input = Rect {
        x: draft_rect.x + 12.0,
        y: draft_rect.y + 10.0,
        w: draft_rect.w - 24.0,
        h: (bar_y - draft_rect.y - 14.0).max(24.0),
    };
    let input_rect = Some(inner_input.scaled(scale));

    let live = voice::listening(state);
    if !has_native_input {
        let draft_display = if state.draft_text.is_empty() {
            if live && state.continuous_listening {
                if zh {
                    "继续补充说明…"
                } else {
                    "Keep speaking or type a follow-up…"
                }
            } else if zh {
                "说说你要做什么，或直接输入…"
            } else {
                "Ask anything or type a command…"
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
                pal.muted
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
        push_text(
            &mut texts,
            Rect {
                x: draft_rect.x + 12.0,
                y: draft_rect.y + 3.0,
                w: draft_rect.w - 24.0,
                h: 12.0,
            },
            model_name.to_string(),
            pal.muted,
            9.5,
            false,
            false,
        );
    }

    // 内嵌操作条（左：带矢量麦克风/波形的语音胶囊；中：按需停止/接管电脑；右：Enter 提示 + 圆形矢量发送钮）
    let voice_ready = state
        .voice_summary
        .as_ref()
        .is_some_and(|v| v.enabled && v.available);
    let mic_hit = if voice_ready || live {
        NotchHit::Mic
    } else {
        NotchHit::OpenVoiceSettings
    };
    let mic_w = if live { 92.0 } else { 78.0 };
    let mic_btn = Rect {
        x: draft_rect.x + 10.0,
        y: bar_y,
        w: mic_w,
        h: bar_h,
    };
    let mic_bg = if live {
        (139, 92, 246, 255)
    } else if hovered_hit == mic_hit {
        pal.surface_hover
    } else {
        pal.surface
    };
    let mic_fg = if live { (255, 255, 255) } else { pal.fg };
    fill_rounded(&mut pixmap, mic_btn.scaled(scale), 15.0 * scale, mic_bg);
    push_hit(&mut hits, mic_hit, mic_btn);
    if live {
        orb::draw_mini_wave(
            &mut pixmap,
            waveform_bars,
            mic_btn.x + 11.0,
            mic_btn.y + mic_btn.h * 0.5,
            scale,
            mic_fg,
        );
    } else {
        orb::draw_mic_icon(
            &mut pixmap,
            mic_btn.x + 17.0,
            mic_btn.y + mic_btn.h * 0.5,
            scale,
            mic_fg,
        );
    }
    push_text(
        &mut texts,
        Rect {
            x: mic_btn.x + if live { 28.0 } else { 25.0 },
            y: mic_btn.y,
            w: mic_btn.w - if live { 34.0 } else { 31.0 },
            h: mic_btn.h,
        },
        match (live, voice_ready, zh) {
            (true, _, true) => "聆听中",
            (true, _, false) => "Listening",
            (_, true, true) => "语音",
            (_, true, false) => "Voice",
            (_, _, true) => "配语音",
            _ => "Voice",
        }
        .into(),
        mic_fg,
        12.0,
        true,
        true,
    );

    let has_mid_action = state.has_stoppable_work();
    if state.cua_turn.is_some() {
        let to_btn = Rect {
            x: mic_btn.x + mic_btn.w + 8.0,
            y: bar_y,
            w: 84.0,
            h: bar_h,
        };
        fill_rounded(
            &mut pixmap,
            to_btn.scaled(scale),
            15.0 * scale,
            pill_bg(NotchHit::Takeover, false),
        );
        push_hit(&mut hits, NotchHit::Takeover, to_btn);
        push_text(
            &mut texts,
            to_btn,
            if zh { "接管电脑" } else { "Take over" }.into(),
            pal.fg,
            11.5,
            true,
            true,
        );
    }
    // 接管只能释放键鼠，运行中的模型另需独立的停止按钮。
    if has_mid_action {
        let stop_btn = Rect {
            x: mic_btn.x + mic_btn.w + 8.0 + if state.cua_turn.is_some() { 92.0 } else { 0.0 },
            y: bar_y,
            w: 62.0,
            h: bar_h,
        };
        fill_rounded(
            &mut pixmap,
            stop_btn.scaled(scale),
            15.0 * scale,
            pal.danger,
        );
        push_hit(&mut hits, NotchHit::Stop, stop_btn);
        push_text(
            &mut texts,
            stop_btn,
            if zh { "停止" } else { "Stop" }.into(),
            pal.btn_fg,
            11.5,
            true,
            true,
        );
    }

    let send_size = 30.0;
    let submit_btn = Rect {
        x: draft_rect.x + draft_rect.w - send_size - 10.0,
        y: bar_y,
        w: send_size,
        h: send_size,
    };
    if !has_mid_action {
        // 模型芯片：展示当前生效模型（自定义或全局默认），点击在悬浮小窗内直接展开内联模型选择列表。
        let model_chip_label = model_picker::chip_label(state);
        let hint_w = if zh { 62.0 } else { 72.0 };
        let model_x = mic_btn.x + mic_btn.w + 6.0;
        let max_model_w = (submit_btn.x - hint_w - 10.0 - model_x).max(0.0);
        if max_model_w >= 58.0 {
            let desired_w =
                (model_chip_label.chars().count() as f32 * 8.4 + 24.0).clamp(74.0, 168.0);
            let model_btn = Rect {
                x: model_x,
                y: bar_y + 2.0,
                w: desired_w.min(max_model_w),
                h: bar_h - 4.0,
            };
            let model_bg = if state.model_picker_open || hovered_hit == NotchHit::ToggleModelPicker
            {
                pal.surface_hover
            } else {
                pal.surface
            };
            let model_border = if state.model_picker_open {
                pal.accent
            } else {
                pal.border
            };
            fill_rounded(&mut pixmap, model_btn.scaled(scale), 13.0 * scale, model_bg);
            stroke_rounded(
                &mut pixmap,
                model_btn.scaled(scale),
                13.0 * scale,
                model_border,
                1.0 * scale,
            );
            push_hit(&mut hits, NotchHit::ToggleModelPicker, model_btn);
            push_text(
                &mut texts,
                model_btn,
                model_chip_label,
                if state.model_picker_open || hovered_hit == NotchHit::ToggleModelPicker {
                    pal.fg
                } else {
                    pal.subtle
                },
                11.0,
                state.model_picker_open,
                true,
            );
        }
        push_text(
            &mut texts,
            Rect {
                x: submit_btn.x - hint_w - 6.0,
                y: bar_y,
                w: hint_w,
                h: bar_h,
            },
            if zh { "Enter 发送" } else { "Enter send" }.into(),
            pal.muted,
            11.0,
            false,
            true,
        );
    }
    fill_rounded(
        &mut pixmap,
        submit_btn.scaled(scale),
        (send_size * 0.5) * scale,
        pal.accent,
    );
    push_hit(&mut hits, NotchHit::Submit, submit_btn);
    if state.pending_submit_request_id.is_some() {
        push_text(
            &mut texts,
            submit_btn,
            "…".into(),
            pal.btn_fg,
            13.0,
            true,
            true,
        );
    } else {
        orb::draw_send_arrow(
            &mut pixmap,
            submit_btn.x + submit_btn.w * 0.5,
            submit_btn.y + submit_btn.h * 0.5,
            scale,
            pal.btn_fg,
        );
    }

    let avail_picker_h = oy + shell_h - 14.0 - (draft_rect.y + draft_rect.h + 8.0);
    if state.model_picker_open && extra_picker > 12.0 && avail_picker_h + 6.0 >= extra_picker - 8.0
    {
        let picker_card = Rect {
            x: draft_rect.x,
            y: draft_rect.y + draft_rect.h + 8.0,
            w: draft_rect.w,
            h: (extra_picker - 8.0).max(40.0),
        };
        model_picker::render_picker(
            state,
            picker_card,
            composer_bg,
            pal,
            scale,
            hovered_hit,
            &mut pixmap,
            &mut hits,
            &mut texts,
        );
    }

    NotchFrame {
        width,
        height,
        shadow_pad_px,
        input_rect,
        input_bg_rgb: (composer_bg.0, composer_bg.1, composer_bg.2),
        input_fg_rgb: pal.fg,
        pixmap,
        hits,
        texts,
    }
}
