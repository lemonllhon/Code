//! Multi-line word-wrapped & scrollable reply renderer for the expanded LCode Dive panel.
//!
//! Displays short/medium replies (1..=8 lines) completely inline with zero clicks,
//! and supports mouse-wheel scrolling, Prev/Next paging, and one-click expand (up to 18 lines)
//! for long standalone assistant responses.

use tiny_skia::Pixmap;

use super::{
    fill_rounded, stroke_rounded, HitRegion, NotchHit, Palette, Rect, TextRun, EXPANDED_W,
};
use crate::state::MinimalShellState;

pub(super) const COLLAPSED_MAX_LINES: usize = 8;
pub(super) const EXPANDED_MAX_LINES: usize = 18;
const META_ROW_H: f32 = 21.0;
const REPLY_LINE_H: f32 = 19.0;
const FOOTER_H: f32 = 22.0;
const REPLY_FONT_PX: f32 = 12.0;
const MAX_WRAPPED_LINES: usize = 400;

fn approx_char_width(ch: char, font_px: f32) -> f32 {
    if ch == '\t' {
        return font_px * 1.1;
    }
    if ch.is_ascii() {
        if matches!(
            ch,
            ' ' | 'i'
                | 'l'
                | 'I'
                | 'j'
                | 't'
                | 'f'
                | 'r'
                | '.'
                | ','
                | ':'
                | ';'
                | '!'
                | '|'
                | '\''
                | '`'
        ) {
            font_px * 0.34
        } else if ch.is_ascii_uppercase() || matches!(ch, 'W' | 'M' | 'w' | 'm' | '@' | '%' | '#') {
            font_px * 0.64
        } else {
            font_px * 0.54
        }
    } else if (ch as u32) >= 0x2E80 {
        // CJK 汉字、全角标点与 Emoji 在 Microsoft YaHei UI 下接近 1em。
        font_px * 1.02
    } else {
        font_px * 0.72
    }
}

/// 将含自然换行的完整回复按估算像素宽度拆分为多行，确保单行 GDI 绘制不截断末尾字符。
pub(super) fn wrap_lines(text: &str, max_w: f32, font_px: f32) -> Vec<String> {
    let budget = (max_w * 0.93).max(font_px * 4.0);
    let mut lines = Vec::new();
    for raw_para in text.split('\n') {
        if lines.len() >= MAX_WRAPPED_LINES {
            break;
        }
        let para = raw_para.trim_end();
        if para.is_empty() {
            if !lines.is_empty() {
                lines.push(String::new());
            }
            continue;
        }
        let mut current = String::new();
        let mut width = 0.0f32;
        for ch in para.chars() {
            let cw = approx_char_width(ch, font_px);
            if !current.is_empty() && width + cw > budget {
                lines.push(current);
                if lines.len() >= MAX_WRAPPED_LINES {
                    return lines;
                }
                current = String::new();
                width = 0.0;
                if ch == ' ' {
                    continue;
                }
            }
            current.push(ch);
            width += cw;
        }
        if !current.is_empty() {
            lines.push(current);
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines
}

pub(super) fn reply_text_width() -> f32 {
    let card_w = EXPANDED_W - 28.0;
    // 左留 52px 给「回复」徽标列，右留 14px 给滚动条与边距。
    (card_w - 66.0).max(120.0)
}

pub(super) fn visible_limit(state: &MinimalShellState) -> usize {
    if state.reply_expanded {
        EXPANDED_MAX_LINES
    } else {
        COLLAPSED_MAX_LINES
    }
}

pub(super) fn meta_rows(state: &MinimalShellState) -> Vec<(&'static str, &str)> {
    let zh = state.is_zh();
    [
        (
            if zh { "计划" } else { "Plan" },
            state.plan_summary.as_deref(),
        ),
        (
            if zh { "工具" } else { "Tools" },
            state.tool_summary.as_deref(),
        ),
    ]
    .into_iter()
    .filter_map(|(k, v)| {
        let trimmed = v?.trim();
        if trimmed.is_empty() || trimmed == "—" {
            None
        } else {
            Some((k, trimmed))
        }
    })
    .collect()
}

pub(super) struct ProgressCardMetrics {
    pub meta: Vec<(&'static str, String)>,
    pub reply_lines: Vec<String>,
    pub visible_lines: usize,
    pub has_footer: bool,
    pub card_h: f32,
}

pub(super) fn metrics(state: &MinimalShellState) -> ProgressCardMetrics {
    let meta: Vec<(&'static str, String)> = meta_rows(state)
        .into_iter()
        .map(|(k, v)| (k, v.to_string()))
        .collect();
    let reply_lines = state
        .effective_reply_text()
        .map(|t| wrap_lines(t, reply_text_width(), REPLY_FONT_PX))
        .unwrap_or_default();
    let has_reply = !reply_lines.is_empty();
    let limit = visible_limit(state);
    let visible_lines = reply_lines.len().min(limit);
    let has_footer = reply_lines.len() > COLLAPSED_MAX_LINES;

    if meta.is_empty() && !has_reply {
        return ProgressCardMetrics {
            meta,
            reply_lines,
            visible_lines: 0,
            has_footer: false,
            card_h: 0.0,
        };
    }

    let mut h = 16.0;
    h += meta.len() as f32 * META_ROW_H;
    if !meta.is_empty() && has_reply {
        h += 5.0; // 分隔线留白
    }
    if has_reply {
        h += visible_lines as f32 * REPLY_LINE_H;
        if has_footer {
            h += 4.0 + FOOTER_H;
        }
    }
    ProgressCardMetrics {
        meta,
        reply_lines,
        visible_lines,
        has_footer,
        card_h: h,
    }
}

pub(super) fn extra_height(state: &MinimalShellState) -> f32 {
    let m = metrics(state);
    if m.card_h > 0.0 {
        m.card_h + 10.0
    } else {
        0.0
    }
}

pub(super) fn scroll_bounds(state: &MinimalShellState) -> (usize, usize) {
    let total = state
        .effective_reply_text()
        .map(|t| wrap_lines(t, reply_text_width(), REPLY_FONT_PX).len())
        .unwrap_or(0);
    let visible = total.min(visible_limit(state));
    (total, visible)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_progress_card(
    state: &MinimalShellState,
    x: f32,
    y: f32,
    w: f32,
    pal: Palette,
    scale: f32,
    hovered_hit: NotchHit,
    pixmap: &mut Pixmap,
    hits: &mut Vec<HitRegion>,
    texts: &mut Vec<TextRun>,
) -> f32 {
    let m = metrics(state);
    if m.card_h <= 0.0 {
        return y;
    }
    let zh = state.is_zh();
    let card = Rect {
        x,
        y,
        w,
        h: m.card_h,
    };
    fill_rounded(pixmap, card.scaled(scale), 14.0 * scale, pal.surface);

    let mut push_hit = |hit: NotchHit, r: Rect| {
        hits.push(HitRegion {
            hit,
            rect: r.scaled(scale),
        });
    };
    let mut push_text =
        |r: Rect, text: String, color_rgb: (u8, u8, u8), font_px: f32, bold: bool, center: bool| {
            if r.w <= 0.0 {
                return;
            }
            texts.push(TextRun {
                rect: r.scaled(scale),
                text,
                color_rgb,
                font_px: font_px * scale,
                bold,
                center,
            });
        };

    let mut row_y = card.y + 8.0;
    for (title, summary) in &m.meta {
        let badge = Rect {
            x: card.x + 10.0,
            y: row_y + 1.0,
            w: 34.0,
            h: 17.0,
        };
        fill_rounded(pixmap, badge.scaled(scale), 5.0 * scale, pal.surface_hover);
        push_text(badge, (*title).into(), pal.subtle, 10.5, true, true);
        push_text(
            Rect {
                x: card.x + 52.0,
                y: row_y,
                w: card.w - 62.0,
                h: 19.0,
            },
            summary.clone(),
            pal.fg,
            12.0,
            false,
            false,
        );
        row_y += META_ROW_H;
    }

    if !m.reply_lines.is_empty() {
        if !m.meta.is_empty() {
            let sep = Rect {
                x: card.x + 10.0,
                y: row_y + 2.0,
                w: card.w - 20.0,
                h: 1.0,
            };
            fill_rounded(pixmap, sep.scaled(scale), 0.5 * scale, pal.border);
            row_y += 5.0;
        }

        let badge = Rect {
            x: card.x + 10.0,
            y: row_y + 1.0,
            w: 34.0,
            h: 17.0,
        };
        fill_rounded(pixmap, badge.scaled(scale), 5.0 * scale, pal.surface_hover);
        push_text(
            badge,
            if zh { "回复" } else { "Reply" }.into(),
            pal.subtle,
            10.5,
            true,
            true,
        );

        let total = m.reply_lines.len();
        let visible = m.visible_lines;
        let max_scroll = total.saturating_sub(visible);
        let start = state.reply_scroll.min(max_scroll);
        let end = (start + visible).min(total);
        let text_w = (card.w - 66.0).max(120.0);

        let reply_top_y = row_y;
        for (i, line) in m.reply_lines[start..end].iter().enumerate() {
            if !line.is_empty() {
                push_text(
                    Rect {
                        x: card.x + 52.0,
                        y: reply_top_y + i as f32 * REPLY_LINE_H,
                        w: text_w,
                        h: REPLY_LINE_H,
                    },
                    line.clone(),
                    pal.fg,
                    REPLY_FONT_PX,
                    false,
                    false,
                );
            }
        }

        if total > visible {
            // 右侧轻量化滚动条，直观指示长回复当前阅读位置。
            let track_h = (visible as f32 * REPLY_LINE_H - 4.0).max(16.0);
            let track = Rect {
                x: card.x + card.w - 8.0,
                y: reply_top_y + 2.0,
                w: 3.0,
                h: track_h,
            };
            fill_rounded(pixmap, track.scaled(scale), 1.5 * scale, pal.border);
            let ratio = visible as f32 / total as f32;
            let thumb_h = (track_h * ratio).clamp(16.0, track_h);
            let frac = if max_scroll == 0 {
                0.0
            } else {
                start as f32 / max_scroll as f32
            };
            let thumb = Rect {
                x: track.x,
                y: track.y + (track_h - thumb_h) * frac,
                w: track.w,
                h: thumb_h,
            };
            fill_rounded(pixmap, thumb.scaled(scale), 1.5 * scale, pal.accent);
        }

        row_y += visible as f32 * REPLY_LINE_H;

        if m.has_footer {
            row_y += 4.0;
            let can_up = start > 0;
            let can_down = end < total;
            let up_btn = Rect {
                x: card.x + 52.0,
                y: row_y,
                w: 44.0,
                h: FOOTER_H,
            };
            if can_up {
                if hovered_hit == NotchHit::ReplyScrollUp {
                    fill_rounded(pixmap, up_btn.scaled(scale), 7.0 * scale, pal.surface_hover);
                }
                push_hit(NotchHit::ReplyScrollUp, up_btn);
            }
            push_text(
                up_btn,
                if zh { "▲ 上" } else { "▲ Up" }.into(),
                if can_up { pal.fg } else { pal.muted },
                10.0,
                false,
                true,
            );

            push_text(
                Rect {
                    x: card.x + 98.0,
                    y: row_y,
                    w: 92.0,
                    h: FOOTER_H,
                },
                if zh {
                    format!("{}-{} / {} 行", start + 1, end, total)
                } else {
                    format!("{}-{} / {}", start + 1, end, total)
                },
                pal.muted,
                10.0,
                false,
                true,
            );

            let down_btn = Rect {
                x: card.x + 192.0,
                y: row_y,
                w: 44.0,
                h: FOOTER_H,
            };
            if can_down {
                if hovered_hit == NotchHit::ReplyScrollDown {
                    fill_rounded(
                        pixmap,
                        down_btn.scaled(scale),
                        7.0 * scale,
                        pal.surface_hover,
                    );
                }
                push_hit(NotchHit::ReplyScrollDown, down_btn);
            }
            push_text(
                down_btn,
                if zh { "下 ▼" } else { "Dn ▼" }.into(),
                if can_down { pal.fg } else { pal.muted },
                10.0,
                false,
                true,
            );

            let toggle_w = if zh { 76.0 } else { 78.0 };
            let toggle_btn = Rect {
                x: card.x + card.w - toggle_w - 10.0,
                y: row_y + 1.0,
                w: toggle_w,
                h: FOOTER_H - 2.0,
            };
            let toggle_bg = if hovered_hit == NotchHit::ToggleReplyExpand {
                pal.surface_hover
            } else {
                pal.bg
            };
            fill_rounded(pixmap, toggle_btn.scaled(scale), 10.0 * scale, toggle_bg);
            stroke_rounded(
                pixmap,
                toggle_btn.scaled(scale),
                10.0 * scale,
                pal.border,
                0.9 * scale,
            );
            push_hit(NotchHit::ToggleReplyExpand, toggle_btn);
            push_text(
                toggle_btn,
                match (state.reply_expanded, zh) {
                    (true, true) => "收起 ▴",
                    (true, false) => "Less ▴",
                    (false, true) => "展开全部 ▾",
                    (false, false) => "Show all ▾",
                }
                .into(),
                pal.fg,
                10.5,
                true,
                true,
            );
        }
    }

    y + m.card_h + 10.0
}
