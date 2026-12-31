//! Inline model picker card & trigger label helpers for the expanded LCode Dive panel.
//!
//! Renders the complete display catalog published by LCode Host
//! and emits hit targets that trigger `assistant.selectModel` / `assistant.navigate`.

use tiny_skia::Pixmap;

use super::{fill_rounded, stroke_rounded, HitRegion, NotchHit, Palette, Rect, TextRun};
use crate::state::MinimalShellState;

pub(super) const VISIBLE_MODEL_ROWS: usize = 6;
// 保留原有六行与最大面板高度，给供应商和视觉筛选单独留一行。
const ROW_H: f32 = 25.0;
const FILTER_H: f32 = 24.0;
const SEP_H: f32 = 5.0;
const SCROLL_BAR_H: f32 = 22.0;
const CARD_PAD_Y: f32 = 6.0;
const CARD_GAP_TOP: f32 = 8.0;

fn clip_chars(raw: &str, max_chars: usize) -> String {
    let mut chars = raw.chars();
    let clipped: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{clipped}…")
    } else {
        clipped
    }
}

pub(super) fn chip_label(state: &MinimalShellState) -> String {
    let zh = state.is_zh();
    let raw = state
        .model_display_name
        .as_deref()
        .or(state.default_model_display_name.as_deref())
        .map(str::trim)
        .filter(|m| !m.is_empty());
    let base = match raw {
        Some(name) => clip_chars(name, 14),
        None => if zh { "选模型" } else { "Model" }.to_string(),
    };
    let arrow = if state.model_picker_open {
        "▴"
    } else {
        "▾"
    };
    format!("{base} {arrow}")
}

pub(super) fn picker_height(state: &MinimalShellState) -> f32 {
    if !state.model_picker_open {
        return 0.0;
    }
    // 动画每帧都会测量，只需知道是否还有下一行，避免反复构建完整候选列表。
    let count = state
        .filtered_model_indices()
        .take(VISIBLE_MODEL_ROWS + 1)
        .count();
    let rows = count.clamp(1, VISIBLE_MODEL_ROWS) as f32;
    let scroll_h = if count > VISIBLE_MODEL_ROWS {
        SCROLL_BAR_H
    } else {
        0.0
    };
    let card_h = CARD_PAD_Y * 2.0 + ROW_H + SEP_H + rows * ROW_H + scroll_h + SEP_H + ROW_H;
    CARD_GAP_TOP
        + card_h
        + if state.model_options.is_empty() {
            0.0
        } else {
            FILTER_H
        }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn render_picker(
    state: &MinimalShellState,
    card: Rect,
    composer_bg: (u8, u8, u8, u8),
    pal: Palette,
    scale: f32,
    hovered_hit: NotchHit,
    pixmap: &mut Pixmap,
    hits: &mut Vec<HitRegion>,
    texts: &mut Vec<TextRun>,
) {
    let zh = state.is_zh();
    fill_rounded(pixmap, card.scaled(scale), 14.0 * scale, composer_bg);
    stroke_rounded(
        pixmap,
        card.scaled(scale),
        14.0 * scale,
        pal.border,
        1.0 * scale,
    );

    let mut push_hit = |hit: NotchHit, r: Rect| {
        hits.push(HitRegion {
            hit,
            rect: r.scaled(scale),
        });
    };
    let mut push_text =
        |r: Rect, text: String, color_rgb: (u8, u8, u8), font_px: f32, bold: bool, center: bool| {
            texts.push(TextRun {
                rect: r.scaled(scale),
                text,
                color_rgb,
                font_px: font_px * scale,
                bold,
                center,
            });
        };
    let draw_sep = |pixmap: &mut Pixmap, y: f32| {
        let sep = Rect {
            x: card.x + 10.0,
            y: y + 2.0,
            w: card.w - 20.0,
            h: 1.0,
        };
        fill_rounded(pixmap, sep.scaled(scale), 0.5 * scale, pal.border);
    };

    let row_x = card.x + 6.0;
    let row_w = card.w - 12.0;
    let mut y = card.y + CARD_PAD_Y;

    // 1. 顶行：跟随 LCode 全局默认模型
    let default_selected = state.selected_model.is_none();
    let default_row = Rect {
        x: row_x,
        y,
        w: row_w,
        h: ROW_H,
    };
    if hovered_hit == NotchHit::SelectModelDefault {
        fill_rounded(
            pixmap,
            default_row.scaled(scale),
            8.0 * scale,
            pal.surface_hover,
        );
    } else if default_selected {
        fill_rounded(pixmap, default_row.scaled(scale), 8.0 * scale, pal.surface);
    }
    push_hit(NotchHit::SelectModelDefault, default_row);
    if default_selected {
        push_text(
            Rect {
                x: row_x + 6.0,
                y,
                w: 16.0,
                h: ROW_H,
            },
            "✓".into(),
            (pal.accent.0, pal.accent.1, pal.accent.2),
            12.0,
            true,
            true,
        );
    }
    let default_label = if zh {
        "跟随 LCode 全局默认"
    } else {
        "Follow LCode default"
    };
    let right_w = 132.0;
    push_text(
        Rect {
            x: row_x + 24.0,
            y,
            w: row_w - right_w - 30.0,
            h: ROW_H,
        },
        default_label.into(),
        pal.fg,
        11.5,
        default_selected,
        false,
    );
    if let Some(def_name) = state
        .default_model_display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        push_text(
            Rect {
                x: row_x + row_w - right_w - 6.0,
                y,
                w: right_w,
                h: ROW_H,
            },
            clip_chars(def_name, 18),
            pal.muted,
            10.5,
            false,
            false,
        );
    }
    y += ROW_H;

    draw_sep(pixmap, y);
    y += SEP_H;

    if !state.model_options.is_empty() {
        let provider = state
            .model_provider_filter
            .as_deref()
            .and_then(|id| state.model_options.iter().find(|opt| opt.provider_id == id));
        let label = provider
            .map(|opt| opt.provider_name.as_str())
            .unwrap_or(if zh {
                "全部供应商"
            } else {
                "All providers"
            });
        let vision = Rect {
            x: row_x + row_w - 100.0,
            y,
            w: 100.0,
            h: FILTER_H,
        };
        let arrows = [
            (NotchHit::ModelProviderPrev, row_x, "‹"),
            (NotchHit::ModelProviderNext, vision.x - 38.0, "›"),
        ];
        for (hit, x, arrow) in arrows {
            let button = Rect {
                x,
                y,
                w: 32.0,
                h: FILTER_H,
            };
            if hovered_hit == hit {
                fill_rounded(pixmap, button.scaled(scale), 6.0 * scale, pal.surface_hover);
            }
            push_hit(hit, button);
            push_text(button, arrow.into(), pal.fg, 16.0, true, true);
        }
        push_text(
            Rect {
                x: row_x + 34.0,
                y,
                w: vision.x - row_x - 74.0,
                h: FILTER_H,
            },
            label.into(),
            pal.fg,
            11.5,
            true,
            true,
        );
        let active = state.model_vision_only;
        let vision_label = match (zh, active) {
            (true, true) => "✓ 仅视觉",
            (true, false) => "仅视觉",
            (false, true) => "✓ Vision only",
            (false, false) => "Vision only",
        };
        fill_rounded(
            pixmap,
            vision.scaled(scale),
            6.0 * scale,
            if hovered_hit == NotchHit::ModelVisionToggle {
                pal.surface_hover
            } else {
                pal.surface
            },
        );
        if active {
            stroke_rounded(pixmap, vision.scaled(scale), 6.0 * scale, pal.accent, scale);
        }
        push_hit(NotchHit::ModelVisionToggle, vision);
        push_text(vision, vision_label.into(), pal.fg, 11.0, active, true);
        y += FILTER_H;
    }

    // 2. 页码按筛选后的行计算，命中仍引用完整目录，否则同名模型会点到另一家供应商。
    let total = state.filtered_model_indices().count();
    if total == 0 {
        push_text(
            Rect {
                x: row_x + 10.0,
                y,
                w: row_w - 20.0,
                h: ROW_H,
            },
            if !state.model_options.is_empty() && state.model_vision_only {
                if zh {
                    "没有视觉模型，关闭“仅视觉”或切换供应商"
                } else {
                    "No vision models. Turn off Vision only or switch providers."
                }
            } else if zh {
                "暂无可用模型，请检查供应商设置"
            } else {
                "No available models. Check provider settings."
            }
            .into(),
            pal.muted,
            11.0,
            false,
            true,
        );
        y += ROW_H;
    } else {
        let max_scroll = total.saturating_sub(VISIBLE_MODEL_ROWS);
        let start = state.model_picker_scroll.min(max_scroll);
        let end = (start + VISIBLE_MODEL_ROWS).min(total);
        for idx in state
            .filtered_model_indices()
            .skip(start)
            .take(VISIBLE_MODEL_ROWS)
        {
            let opt = &state.model_options[idx];
            let hit = NotchHit::SelectModelItem(idx);
            let is_selected = state.selected_model.as_ref().is_some_and(|sel| {
                sel.provider_id == opt.provider_id && sel.model_id == opt.model_id
            });
            let row = Rect {
                x: row_x,
                y,
                w: row_w,
                h: ROW_H,
            };
            if hovered_hit == hit {
                fill_rounded(pixmap, row.scaled(scale), 8.0 * scale, pal.surface_hover);
            } else if is_selected {
                fill_rounded(pixmap, row.scaled(scale), 8.0 * scale, pal.surface);
            }
            push_hit(hit, row);
            if is_selected {
                push_text(
                    Rect {
                        x: row_x + 6.0,
                        y,
                        w: 16.0,
                        h: ROW_H,
                    },
                    "✓".into(),
                    (pal.accent.0, pal.accent.1, pal.accent.2),
                    12.0,
                    true,
                    true,
                );
            }
            let prov_w = if state.model_provider_filter.is_none() {
                112.0
            } else {
                0.0
            };
            let badge_w = if opt.supports_vision_input { 52.0 } else { 0.0 };
            push_text(
                Rect {
                    x: row_x + 24.0,
                    y,
                    w: row_w - prov_w - badge_w - 30.0,
                    h: ROW_H,
                },
                opt.label.clone(),
                pal.fg,
                11.5,
                is_selected,
                false,
            );
            let provider_x = row_x + row_w - prov_w - 6.0;
            if opt.supports_vision_input {
                let badge = Rect {
                    x: provider_x - badge_w + 2.0,
                    y: y + 3.0,
                    w: badge_w - 6.0,
                    h: ROW_H - 6.0,
                };
                stroke_rounded(pixmap, badge.scaled(scale), 5.0 * scale, pal.border, scale);
                push_text(
                    badge,
                    if zh { "视觉" } else { "Vision" }.into(),
                    pal.subtle,
                    10.0,
                    true,
                    true,
                );
            }
            if prov_w > 0.0 {
                push_text(
                    Rect {
                        x: provider_x,
                        y,
                        w: prov_w,
                        h: ROW_H,
                    },
                    opt.provider_name.clone(),
                    pal.muted,
                    10.5,
                    false,
                    false,
                );
            }
            y += ROW_H;
        }
        if total > VISIBLE_MODEL_ROWS {
            let can_up = start > 0;
            let can_down = end < total;
            let up_btn = Rect {
                x: row_x + 6.0,
                y,
                w: 72.0,
                h: SCROLL_BAR_H,
            };
            if can_up {
                if hovered_hit == NotchHit::ModelPickerScrollUp {
                    fill_rounded(pixmap, up_btn.scaled(scale), 6.0 * scale, pal.surface_hover);
                }
                push_hit(NotchHit::ModelPickerScrollUp, up_btn);
            }
            push_text(
                up_btn,
                if zh { "▲ 上翻" } else { "▲ Prev" }.into(),
                if can_up { pal.subtle } else { pal.muted },
                10.0,
                false,
                true,
            );
            push_text(
                Rect {
                    x: row_x + 80.0,
                    y,
                    w: row_w - 160.0,
                    h: SCROLL_BAR_H,
                },
                format!("{}-{} / {}", start + 1, end, total),
                pal.muted,
                10.0,
                false,
                true,
            );
            let down_btn = Rect {
                x: row_x + row_w - 78.0,
                y,
                w: 72.0,
                h: SCROLL_BAR_H,
            };
            if can_down {
                if hovered_hit == NotchHit::ModelPickerScrollDown {
                    fill_rounded(
                        pixmap,
                        down_btn.scaled(scale),
                        6.0 * scale,
                        pal.surface_hover,
                    );
                }
                push_hit(NotchHit::ModelPickerScrollDown, down_btn);
            }
            push_text(
                down_btn,
                if zh { "下翻 ▼" } else { "Next ▼" }.into(),
                if can_down { pal.subtle } else { pal.muted },
                10.0,
                false,
                true,
            );
            y += SCROLL_BAR_H;
        }
    }

    draw_sep(pixmap, y);
    y += SEP_H;

    // 3. 底行：前往 LCode 管理模型供应商
    let manage_row = Rect {
        x: row_x,
        y,
        w: row_w,
        h: ROW_H,
    };
    if hovered_hit == NotchHit::OpenModelSettings {
        fill_rounded(
            pixmap,
            manage_row.scaled(scale),
            8.0 * scale,
            pal.surface_hover,
        );
    }
    push_hit(NotchHit::OpenModelSettings, manage_row);
    push_text(
        Rect {
            x: row_x + 12.0,
            y,
            w: row_w - 24.0,
            h: ROW_H,
        },
        if zh {
            "管理模型供应商 ↗"
        } else {
            "Manage model providers ↗"
        }
        .into(),
        pal.fg,
        11.5,
        true,
        false,
    );
}
