//! Dynamic Notch visual layout, spring motion, hit-testing, and pure software rendering.
//!
//! Critically damped spring motion and Dynamic Notch proportions adapted from BUADive
//! (commit ab3cfb13, MIT license): `crates/buadive-app/src/notch.rs`.

use tiny_skia::{Color, FillRule, Paint, PathBuilder, Pixmap, Stroke, Transform};

use crate::protocol::{ProgressPhase, TakeoverPhase, ThemeKind};
use crate::state::MinimalShellState;

pub const COLLAPSED_W: i32 = 248;
pub const COLLAPSED_H: i32 = 40;
pub const EXPANDED_W: i32 = 468;
pub const EXPANDED_COMPACT_H: i32 = 168;
pub const EXPANDED_DETAILED_H: i32 = 216;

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

/// Critically damped spring extracted from BUADive's Dynamic Notch.
#[derive(Debug, Clone, Copy, Default)]
pub struct Spring {
    pub value: f32,
    pub velocity: f32,
}

impl Spring {
    pub fn advance(&mut self, target: f32, dt: f32, reduced: bool) -> bool {
        let rate = std::f32::consts::TAU / 0.28;
        let decay = (-rate * dt).exp();
        let offset = self.value - target;
        let slope = self.velocity + rate * offset;
        self.value = target + (offset + slope * dt) * decay;
        self.velocity = (self.velocity - rate * slope * dt) * decay;
        if reduced || ((self.value - target).abs() < 0.001 && self.velocity.abs() < 0.01) {
            self.value = target;
            self.velocity = 0.0;
            return true;
        }
        false
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotchHit {
    None,
    DragBar,
    ToggleExpand,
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
    border: (u8, u8, u8, u8),
    fg: (u8, u8, u8),
    subtle: (u8, u8, u8),
    accent: (u8, u8, u8, u8),
    danger: (u8, u8, u8, u8),
    ok: (u8, u8, u8, u8),
    warn: (u8, u8, u8, u8),
    btn_fg: (u8, u8, u8),
}

fn palette_for(theme: ThemeKind) -> Palette {
    match theme {
        ThemeKind::Light => Palette {
            bg: (246, 246, 244, 248),
            surface: (255, 255, 255, 255),
            border: (212, 214, 210, 255),
            fg: (24, 26, 28),
            subtle: (102, 108, 114),
            accent: (32, 36, 42, 255),
            danger: (210, 48, 44, 255),
            ok: (26, 138, 72, 255),
            warn: (196, 128, 18, 255),
            btn_fg: (255, 255, 255),
        },
        ThemeKind::Dark | ThemeKind::System => Palette {
            bg: (22, 24, 28, 248),
            surface: (34, 37, 44, 255),
            border: (64, 69, 79, 255),
            fg: (242, 244, 248),
            subtle: (154, 160, 172),
            accent: (58, 130, 246, 255),
            danger: (224, 64, 58, 255),
            ok: (46, 196, 112, 255),
            warn: (238, 172, 42, 255),
            btn_fg: (255, 255, 255),
        },
    }
}

fn rounded_rect_path(rect: Rect, radius: f32) -> Option<tiny_skia::Path> {
    let r = radius.min(rect.w * 0.5).min(rect.h * 0.5);
    let mut pb = PathBuilder::new();
    pb.move_to(rect.x + r, rect.y);
    pb.line_to(rect.x + rect.w - r, rect.y);
    pb.quad_to(rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + r);
    pb.line_to(rect.x + rect.w, rect.y + rect.h - r);
    pb.quad_to(rect.x + rect.w, rect.y + rect.h, rect.x + rect.w - r, rect.y + rect.h);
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
        pixmap.fill_path(&path, &paint, FillRule::Winding, Transform::identity(), None);
    }
}

fn stroke_rounded(pixmap: &mut Pixmap, rect: Rect, radius: f32, rgba: (u8, u8, u8, u8), width: f32) {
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

fn status_color(state: &MinimalShellState, pal: Palette) -> (u8, u8, u8, u8) {
    if state.cua_turn.is_some() {
        return pal.danger;
    }
    if state.active_dictation.is_some() {
        return pal.warn;
    }
    match state.phase {
        ProgressPhase::Running => pal.accent,
        ProgressPhase::Completed => pal.ok,
        ProgressPhase::WaitingApproval | ProgressPhase::Unknown => pal.warn,
        ProgressPhase::Error | ProgressPhase::Disconnected => pal.danger,
        ProgressPhase::Idle => pal.ok,
    }
}

fn status_label(state: &MinimalShellState) -> String {
    let zh = state.is_zh();
    if let Some(to) = &state.takeover_state {
        return match to.state {
            TakeoverPhase::Stopping => {
                if zh { "正在释放键鼠…".into() } else { "Releasing input...".into() }
            }
            TakeoverPhase::Released => {
                if zh { "已释放键鼠".into() } else { "Input released".into() }
            }
            TakeoverPhase::Unknown => {
                if zh { "释放未确认".into() } else { "Release unconfirmed".into() }
            }
        };
    }
    if state.cua_turn.is_some() {
        return if zh { "电脑操作进行中".into() } else { "Computer use active".into() };
    }
    if state.active_dictation.is_some() {
        return if zh { "正在听写…".into() } else { "Listening...".into() };
    }
    match state.phase {
        ProgressPhase::Running => state
            .step_summary
            .clone()
            .unwrap_or_else(|| if zh { "执行中…".into() } else { "Running...".into() }),
        ProgressPhase::WaitingApproval => {
            if zh { "等待审批".into() } else { "Waiting for approval".into() }
        }
        ProgressPhase::Completed => {
            if zh { "已完成".into() } else { "Completed".into() }
        }
        ProgressPhase::Disconnected => {
            if zh { "已断开".into() } else { "Disconnected".into() }
        }
        ProgressPhase::Unknown => {
            if zh { "结果未知".into() } else { "Outcome unknown".into() }
        }
        ProgressPhase::Error => {
            if zh { "执行出错".into() } else { "Error".into() }
        }
        ProgressPhase::Idle => {
            if zh { "就绪 · 问一问".into() } else { "Ready · Ask".into() }
        }
    }
}

pub fn render_notch(
    state: &MinimalShellState,
    expanded: bool,
    detail: NotchDetail,
    waveform_bars: &[f32; 12],
) -> NotchFrame {
    let zh = state.is_zh();
    let pal = palette_for(state.theme);
    let width = if expanded { EXPANDED_W } else { COLLAPSED_W };
    let height = if !expanded {
        COLLAPSED_H
    } else if detail == NotchDetail::Detailed {
        EXPANDED_DETAILED_H
    } else {
        EXPANDED_COMPACT_H
    };
    let mut pixmap = Pixmap::new(width as u32, height as u32).expect("valid notch pixmap");
    let mut hits = Vec::new();
    let mut texts = Vec::new();

    let outer = Rect {
        x: 2.0,
        y: 2.0,
        w: width as f32 - 4.0,
        h: height as f32 - 4.0,
    };
    let radius = if expanded { 16.0 } else { 18.0 };
    fill_rounded(&mut pixmap, outer, radius, pal.bg);
    stroke_rounded(&mut pixmap, outer, radius, pal.border, 1.25);

    let dot_rect = Rect {
        x: 14.0,
        y: 15.0,
        w: 10.0,
        h: 10.0,
    };
    fill_rounded(&mut pixmap, dot_rect, 5.0, status_color(state, pal));

    if !expanded {
        hits.push(HitRegion {
            hit: NotchHit::ToggleExpand,
            rect: outer,
        });
        let show_takeover = state.cua_turn.is_some();
        let text_w = if show_takeover { outer.w - 116.0 } else { outer.w - 40.0 };
        texts.push(TextRun {
            rect: Rect {
                x: 32.0,
                y: 10.0,
                w: text_w.max(60.0),
                h: 20.0,
            },
            text: status_label(state),
            color_rgb: pal.fg,
            font_px: 13.0,
            bold: true,
            center: false,
        });
        // 收起态在 CUA 活动期间仍保留可达的接管入口（开发方案 §1.2）。
        if show_takeover {
            let btn = Rect {
                x: outer.w - 76.0,
                y: 8.0,
                w: 70.0,
                h: 24.0,
            };
            fill_rounded(&mut pixmap, btn, 12.0, pal.danger);
            hits.push(HitRegion {
                hit: NotchHit::Takeover,
                rect: btn,
            });
            texts.push(TextRun {
                rect: btn,
                text: if zh { "接管" } else { "Takeover" }.into(),
                color_rgb: pal.btn_fg,
                font_px: 12.0,
                bold: true,
                center: true,
            });
        }
        return NotchFrame {
            width,
            height,
            pixmap,
            hits,
            texts,
        };
    }

    // Header drag bar & binding summary
    let header_rect = Rect {
        x: 4.0,
        y: 4.0,
        w: width as f32 - 8.0,
        h: 32.0,
    };
    hits.push(HitRegion {
        hit: NotchHit::DragBar,
        rect: header_rect,
    });
    let binding_label = match (&state.workspace_display_name, &state.session_display_name) {
        (Some(w), Some(s)) => format!("{w} · {s}"),
        (Some(w), None) => w.clone(),
        _ => if zh { "LCode 桌面助手 · 问一问" } else { "LCode Assistant · Ask" }.into(),
    };
    texts.push(TextRun {
        rect: Rect {
            x: 32.0,
            y: 11.0,
            w: width as f32 - 156.0,
            h: 18.0,
        },
        text: binding_label,
        color_rgb: pal.fg,
        font_px: 13.0,
        bold: true,
        center: false,
    });

    let open_btn = Rect {
        x: width as f32 - 118.0,
        y: 8.0,
        w: 76.0,
        h: 24.0,
    };
    fill_rounded(&mut pixmap, open_btn, 10.0, pal.surface);
    stroke_rounded(&mut pixmap, open_btn, 10.0, pal.border, 1.0);
    hits.push(HitRegion {
        hit: NotchHit::OpenSession,
        rect: open_btn,
    });
    texts.push(TextRun {
        rect: open_btn,
        text: if zh { "打开会话" } else { "Open" }.into(),
        color_rgb: pal.fg,
        font_px: 11.5,
        bold: false,
        center: true,
    });

    let collapse_btn = Rect {
        x: width as f32 - 36.0,
        y: 8.0,
        w: 24.0,
        h: 24.0,
    };
    fill_rounded(&mut pixmap, collapse_btn, 10.0, pal.surface);
    hits.push(HitRegion {
        hit: NotchHit::ToggleExpand,
        rect: collapse_btn,
    });
    texts.push(TextRun {
        rect: collapse_btn,
        text: "–".into(),
        color_rgb: pal.subtle,
        font_px: 13.0,
        bold: true,
        center: true,
    });

    // Status & optional waveform / detail line
    let status_rect = Rect {
        x: 14.0,
        y: 40.0,
        w: width as f32 - 28.0,
        h: 20.0,
    };
    let status_line = if let Some(err) = &state.last_dictation_error {
        err.clone()
    } else if let Some(dict) = &state.active_dictation {
        if !dict.interim_preview.is_empty() {
            dict.interim_preview.clone()
        } else {
            status_label(state)
        }
    } else {
        status_label(state)
    };
    texts.push(TextRun {
        rect: status_rect,
        text: status_line,
        color_rgb: pal.subtle,
        font_px: 12.0,
        bold: false,
        center: false,
    });

    if state.active_dictation.is_some() {
        for (idx, &lvl) in waveform_bars.iter().enumerate() {
            let bar_h = (4.0 + lvl.clamp(0.0, 1.0) * 14.0).min(18.0);
            let bar = Rect {
                x: width as f32 - 96.0 + idx as f32 * 6.5,
                y: 50.0 - bar_h * 0.5,
                w: 3.5,
                h: bar_h,
            };
            fill_rounded(&mut pixmap, bar, 1.5, pal.warn);
        }
    }

    // Draft input box (isolated from LCode main window draft!)
    let draft_rect = Rect {
        x: 14.0,
        y: 66.0,
        w: width as f32 - 28.0,
        h: if detail == NotchDetail::Detailed { 76.0 } else { 48.0 },
    };
    fill_rounded(&mut pixmap, draft_rect, 10.0, pal.surface);
    stroke_rounded(&mut pixmap, draft_rect, 10.0, pal.border, 1.0);
    hits.push(HitRegion {
        hit: NotchHit::DraftBox,
        rect: draft_rect,
    });
    let draft_display = if state.draft_text.is_empty() {
        if zh {
            "输入问题或点击麦克风听写（仅问一问）…"
        } else {
            "Type or dictate a question (Ask mode)..."
        }
        .to_string()
    } else {
        state.draft_text.clone()
    };
    texts.push(TextRun {
        rect: Rect {
            x: draft_rect.x + 10.0,
            y: draft_rect.y + 8.0,
            w: draft_rect.w - 20.0,
            h: draft_rect.h - 16.0,
        },
        text: draft_display,
        color_rgb: if state.draft_text.is_empty() {
            pal.subtle
        } else {
            pal.fg
        },
        font_px: 13.0,
        bold: false,
        center: false,
    });

    if detail == NotchDetail::Detailed {
        let model_name = state
            .model_display_name
            .as_deref()
            .unwrap_or(if zh { "沿用当前会话模型" } else { "Session default model" });
        let voice_label = match &state.voice_summary {
            Some(v) if v.enabled && v.available => v
                .primary_channel_label
                .clone()
                .unwrap_or_else(|| if zh { "语音就绪" } else { "Voice ready" }.into()),
            _ => if zh { "语音未配置" } else { "Voice unconfigured" }.into(),
        };
        texts.push(TextRun {
            rect: Rect {
                x: 14.0,
                y: 148.0,
                w: width as f32 - 28.0,
                h: 18.0,
            },
            text: format!("{model_name} · {voice_label}"),
            color_rgb: pal.subtle,
            font_px: 11.0,
            bold: false,
            center: false,
        });
    }

    // Bottom action bar
    let bar_y = height as f32 - 40.0;
    let voice_ready = state
        .voice_summary
        .as_ref()
        .is_some_and(|v| v.enabled && v.available);
    let mic_btn = Rect {
        x: 14.0,
        y: bar_y,
        w: 92.0,
        h: 28.0,
    };
    let mic_bg = if state.active_dictation.is_some() {
        pal.warn
    } else {
        pal.surface
    };
    fill_rounded(&mut pixmap, mic_btn, 10.0, mic_bg);
    stroke_rounded(&mut pixmap, mic_btn, 10.0, pal.border, 1.0);
    hits.push(HitRegion {
        hit: if voice_ready || state.active_dictation.is_some() {
            NotchHit::Mic
        } else {
            NotchHit::OpenVoiceSettings
        },
        rect: mic_btn,
    });
    texts.push(TextRun {
        rect: mic_btn,
        text: if state.active_dictation.is_some() {
            if zh { "停录" } else { "Stop mic" }
        } else if voice_ready {
            if zh { "语音听写" } else { "Dictate" }
        } else if zh {
            "配置语音"
        } else {
            "Setup voice"
        }
        .into(),
        color_rgb: if state.active_dictation.is_some() {
            pal.btn_fg
        } else {
            pal.fg
        },
        font_px: 12.0,
        bold: true,
        center: true,
    });

    if state.cua_turn.is_some() {
        let to_btn = Rect {
            x: 114.0,
            y: bar_y,
            w: 102.0,
            h: 28.0,
        };
        fill_rounded(&mut pixmap, to_btn, 10.0, pal.danger);
        hits.push(HitRegion {
            hit: NotchHit::Takeover,
            rect: to_btn,
        });
        texts.push(TextRun {
            rect: to_btn,
            text: if zh { "接管电脑" } else { "Take over" }.into(),
            color_rgb: pal.btn_fg,
            font_px: 12.0,
            bold: true,
            center: true,
        });
    } else if state.active_foreground_execution_id.is_some() {
        let stop_btn = Rect {
            x: 114.0,
            y: bar_y,
            w: 84.0,
            h: 28.0,
        };
        fill_rounded(&mut pixmap, stop_btn, 10.0, pal.surface);
        stroke_rounded(&mut pixmap, stop_btn, 10.0, pal.border, 1.0);
        hits.push(HitRegion {
            hit: NotchHit::Stop,
            rect: stop_btn,
        });
        texts.push(TextRun {
            rect: stop_btn,
            text: if zh { "停止" } else { "Stop" }.into(),
            color_rgb: pal.fg,
            font_px: 12.0,
            bold: true,
            center: true,
        });
    }

    let submit_btn = Rect {
        x: width as f32 - 96.0,
        y: bar_y,
        w: 82.0,
        h: 28.0,
    };
    fill_rounded(&mut pixmap, submit_btn, 10.0, pal.accent);
    hits.push(HitRegion {
        hit: NotchHit::Submit,
        rect: submit_btn,
    });
    texts.push(TextRun {
        rect: submit_btn,
        text: if zh { "发送" } else { "Send" }.into(),
        color_rgb: pal.btn_fg,
        font_px: 12.0,
        bold: true,
        center: true,
    });

    NotchFrame {
        width,
        height,
        pixmap,
        hits,
        texts,
    }
}
