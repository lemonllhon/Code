//! Click-through full-screen visual overlay for LCode Dive & LCode Main Computer Use.
//!
//! Renders animated virtual cursor, action pill badges, click ripples, drag trails,
//! highlight boxes, and teaching guide arrows with `tiny-skia`.
//! On Windows, mounts an independent full-virtual-screen layered window with
//! `WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOPMOST` and
//! `WDA_EXCLUDEFROMCAPTURE` so it never steals clicks/focus and stays completely
//! invisible to Computer Use screenshots.

use tiny_skia::{
    Color, FillRule, LineCap, LineJoin, Paint, PathBuilder, Pixmap, Stroke, Transform,
};

use crate::notch_ui::{Rect, Spring, TextRun};
use crate::protocol::{OverlayBoxStyle, OverlayEventPayload};

const DEFAULT_CURSOR_TTL_MS: u64 = 2_400;
const RIPPLE_TTL_MS: u64 = 560;
const DRAG_TTL_MS: u64 = 1_100;
const DEFAULT_ANNOTATION_TTL_MS: u64 = 5_000;

#[derive(Debug, Clone)]
struct ClickRipple {
    x: f32,
    y: f32,
    born_ms: u64,
    ttl_ms: u64,
    color_rgba: (u8, u8, u8, u8),
}

#[derive(Debug, Clone)]
struct DragTrail {
    from_x: f32,
    from_y: f32,
    to_x: f32,
    to_y: f32,
    label: Option<String>,
    born_ms: u64,
    ttl_ms: u64,
}

#[derive(Debug, Clone)]
struct HighlightBox {
    id: String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    label: Option<String>,
    style: OverlayBoxStyle,
    born_ms: u64,
    expires_ms: u64,
}

#[derive(Debug, Clone)]
struct ArrowHint {
    id: String,
    from_x: f32,
    from_y: f32,
    to_x: f32,
    to_y: f32,
    label: Option<String>,
    born_ms: u64,
    expires_ms: u64,
}

#[derive(Debug, Clone)]
pub struct OverlayFrame {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: i32,
    pub height: i32,
    pub pixmap: Pixmap,
    pub texts: Vec<TextRun>,
}

/// Cross-platform pure state + renderer for the click-through screen visual cues.
#[derive(Debug, Clone)]
pub struct OverlayState {
    cursor_x: Spring,
    cursor_y: Spring,
    cursor_target: (f32, f32),
    cursor_visible: bool,
    cursor_label: Option<String>,
    cursor_expires_ms: u64,
    ripples: Vec<ClickRipple>,
    drags: Vec<DragTrail>,
    boxes: Vec<HighlightBox>,
    arrows: Vec<ArrowHint>,
}

impl Default for OverlayState {
    fn default() -> Self {
        Self::new()
    }
}

impl OverlayState {
    pub fn new() -> Self {
        Self {
            cursor_x: Spring::new(0.0),
            cursor_y: Spring::new(0.0),
            cursor_target: (0.0, 0.0),
            cursor_visible: false,
            cursor_label: None,
            cursor_expires_ms: 0,
            ripples: Vec::new(),
            drags: Vec::new(),
            boxes: Vec::new(),
            arrows: Vec::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        !self.cursor_visible
            && self.ripples.is_empty()
            && self.drags.is_empty()
            && self.boxes.is_empty()
            && self.arrows.is_empty()
    }

    pub fn clear_all(&mut self) {
        self.cursor_visible = false;
        self.cursor_label = None;
        self.ripples.clear();
        self.drags.clear();
        self.boxes.clear();
        self.arrows.clear();
    }

    pub fn apply_event(&mut self, event: OverlayEventPayload, now_ms: u64) {
        match event {
            OverlayEventPayload::CursorMove {
                x,
                y,
                label,
                duration_ms,
            } => {
                let fx = x as f32;
                let fy = y as f32;
                if !self.cursor_visible {
                    self.cursor_x = Spring::new(fx);
                    self.cursor_y = Spring::new(fy);
                }
                self.cursor_target = (fx, fy);
                self.cursor_visible = true;
                if label.is_some() {
                    self.cursor_label = label;
                }
                let ttl = duration_ms
                    .map(|d| (d as u64).max(DEFAULT_CURSOR_TTL_MS))
                    .unwrap_or(DEFAULT_CURSOR_TTL_MS);
                self.cursor_expires_ms = now_ms.saturating_add(ttl);
            }
            OverlayEventPayload::ClickRipple {
                x,
                y,
                button,
                label,
            } => {
                let fx = x as f32;
                let fy = y as f32;
                if !self.cursor_visible {
                    self.cursor_x = Spring::new(fx);
                    self.cursor_y = Spring::new(fy);
                }
                self.cursor_target = (fx, fy);
                self.cursor_visible = true;
                if label.is_some() {
                    self.cursor_label = label;
                }
                self.cursor_expires_ms = now_ms.saturating_add(DEFAULT_CURSOR_TTL_MS);
                let color_rgba = match button.as_deref() {
                    Some("right") => (235, 148, 36, 235),
                    Some("middle") => (148, 108, 245, 235),
                    _ => (56, 152, 255, 240),
                };
                self.ripples.push(ClickRipple {
                    x: fx,
                    y: fy,
                    born_ms: now_ms,
                    ttl_ms: RIPPLE_TTL_MS,
                    color_rgba,
                });
                if self.ripples.len() > 8 {
                    self.ripples.remove(0);
                }
            }
            OverlayEventPayload::DragPath {
                from_x,
                from_y,
                to_x,
                to_y,
                label,
            } => {
                self.cursor_x = Spring::new(from_x as f32);
                self.cursor_y = Spring::new(from_y as f32);
                self.cursor_target = (to_x as f32, to_y as f32);
                self.cursor_visible = true;
                self.cursor_label = label.clone();
                self.cursor_expires_ms = now_ms.saturating_add(DEFAULT_CURSOR_TTL_MS);
                self.drags.push(DragTrail {
                    from_x: from_x as f32,
                    from_y: from_y as f32,
                    to_x: to_x as f32,
                    to_y: to_y as f32,
                    label,
                    born_ms: now_ms,
                    ttl_ms: DRAG_TTL_MS,
                });
                if self.drags.len() > 4 {
                    self.drags.remove(0);
                }
            }
            OverlayEventPayload::HighlightBox {
                id,
                x,
                y,
                width,
                height,
                label,
                style,
                ttl_ms,
            } => {
                self.boxes.retain(|b| b.id != id);
                let ttl = ttl_ms
                    .map(|v| v as u64)
                    .unwrap_or(DEFAULT_ANNOTATION_TTL_MS);
                self.boxes.push(HighlightBox {
                    id,
                    x: x as f32,
                    y: y as f32,
                    w: width as f32,
                    h: height as f32,
                    label,
                    style,
                    born_ms: now_ms,
                    expires_ms: now_ms.saturating_add(ttl),
                });
                if self.boxes.len() > 12 {
                    self.boxes.remove(0);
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
                self.arrows.retain(|a| a.id != id);
                let ttl = ttl_ms
                    .map(|v| v as u64)
                    .unwrap_or(DEFAULT_ANNOTATION_TTL_MS);
                self.arrows.push(ArrowHint {
                    id,
                    from_x: from_x as f32,
                    from_y: from_y as f32,
                    to_x: to_x as f32,
                    to_y: to_y as f32,
                    label,
                    born_ms: now_ms,
                    expires_ms: now_ms.saturating_add(ttl),
                });
                if self.arrows.len() > 8 {
                    self.arrows.remove(0);
                }
            }
            OverlayEventPayload::Clear { id } => {
                if let Some(target_id) = id {
                    self.boxes.retain(|b| b.id != target_id);
                    self.arrows.retain(|a| a.id != target_id);
                } else {
                    self.clear_all();
                }
            }
        }
    }

    /// Advances spring cursor and expires finished visual cues. Returns `true` when still active.
    pub fn tick(&mut self, dt: f32, now_ms: u64) -> bool {
        if self.cursor_visible {
            if now_ms >= self.cursor_expires_ms {
                self.cursor_visible = false;
                self.cursor_label = None;
            } else {
                let _ = self.cursor_x.advance(self.cursor_target.0, dt, false);
                let _ = self.cursor_y.advance(self.cursor_target.1, dt, false);
            }
        }
        self.ripples
            .retain(|r| now_ms.saturating_sub(r.born_ms) < r.ttl_ms);
        self.drags
            .retain(|d| now_ms.saturating_sub(d.born_ms) < d.ttl_ms);
        self.boxes.retain(|b| now_ms < b.expires_ms);
        self.arrows.retain(|a| now_ms < a.expires_ms);
        !self.is_empty()
    }

    /// 普通动作只重绘光标、轨迹和标签所在区域，避免高分辨率多屏每帧分配整张桌面。
    pub fn paint_bounds(&self, screen: (i32, i32, i32, i32), scale: f32) -> (i32, i32, i32, i32) {
        if !self.cursor_visible || !self.arrows.is_empty() {
            return screen;
        }
        let (x, y, w, h) = screen;
        let (mut left, mut top) = (self.cursor_x.value, self.cursor_y.value);
        let (mut right, mut bottom) = (left, top);
        let mut include = |px: f32, py: f32| {
            left = left.min(px);
            right = right.max(px);
            top = top.min(py);
            bottom = bottom.max(py);
        };
        for ripple in &self.ripples {
            include(ripple.x, ripple.y);
        }
        // 控件点击自带高亮框。之前只要出现框就回退到整张虚拟桌面，多屏下会拖慢第一帧。
        for target in &self.boxes {
            include(target.x, target.y);
            include(target.x + target.w, target.y + target.h);
        }
        for drag in &self.drags {
            include(drag.from_x, drag.from_y);
            include(drag.to_x, drag.to_y);
        }
        let x1 = ((left - 300.0 * scale).floor() as i32).clamp(x, x + w - 1);
        let y1 = ((top - 56.0 * scale).floor() as i32).clamp(y, y + h - 1);
        let x2 = ((right + 300.0 * scale).ceil() as i32).clamp(x1 + 1, x + w);
        let y2 = ((bottom + 56.0 * scale).ceil() as i32).clamp(y1 + 1, y + h);
        (x1, y1, x2 - x1, y2 - y1)
    }

    pub fn render(
        &self,
        origin_x: i32,
        origin_y: i32,
        width: i32,
        height: i32,
        scale: f32,
        now_ms: u64,
    ) -> OverlayFrame {
        let w = width.max(1);
        let h = height.max(1);
        let mut pixmap = Pixmap::new(w as u32, h as u32).expect("overlay pixmap");
        let mut texts = Vec::new();
        let ox = origin_x as f32;
        let oy = origin_y as f32;

        // 1. Highlight boxes (focus / teach / warning)
        for bx in &self.boxes {
            let fade = fade_alpha(now_ms, bx.born_ms, bx.expires_ms);
            let (r, g, b) = match bx.style {
                OverlayBoxStyle::Focus => (56, 152, 255),
                OverlayBoxStyle::Teach => (34, 197, 94),
                OverlayBoxStyle::Warning => (239, 68, 68),
            };
            let local = Rect {
                x: bx.x - ox,
                y: bx.y - oy,
                w: bx.w,
                h: bx.h,
            };
            fill_rounded_rect(
                &mut pixmap,
                local,
                8.0 * scale,
                (r, g, b, (36.0 * fade) as u8),
            );
            stroke_rounded_rect(
                &mut pixmap,
                local,
                8.0 * scale,
                (r, g, b, (240.0 * fade) as u8),
                2.6 * scale,
            );
            if let Some(label) = &bx.label {
                draw_badge_pill(
                    &mut pixmap,
                    &mut texts,
                    local.x,
                    (local.y - 26.0 * scale).max(6.0),
                    label,
                    (r, g, b, (235.0 * fade) as u8),
                    scale,
                );
            }
        }

        // 2. Guide arrows (teaching overlays)
        for ar in &self.arrows {
            let fade = fade_alpha(now_ms, ar.born_ms, ar.expires_ms);
            draw_arrow(
                &mut pixmap,
                (ar.from_x - ox, ar.from_y - oy),
                (ar.to_x - ox, ar.to_y - oy),
                (34, 197, 94, (240.0 * fade) as u8),
                3.2 * scale,
                scale,
            );
            if let Some(label) = &ar.label {
                let mx = (ar.from_x + ar.to_x) * 0.5 - ox;
                let my = (ar.from_y + ar.to_y) * 0.5 - oy - 24.0 * scale;
                draw_badge_pill(
                    &mut pixmap,
                    &mut texts,
                    mx,
                    my.max(6.0),
                    label,
                    (24, 30, 42, (235.0 * fade) as u8),
                    scale,
                );
            }
        }

        // 3. Drag paths
        for dr in &self.drags {
            let progress =
                (now_ms.saturating_sub(dr.born_ms) as f32 / dr.ttl_ms as f32).clamp(0.0, 1.0);
            let alpha = ((1.0 - progress) * 220.0) as u8;
            draw_arrow(
                &mut pixmap,
                (dr.from_x - ox, dr.from_y - oy),
                (dr.to_x - ox, dr.to_y - oy),
                (56, 152, 255, alpha),
                2.5 * scale,
                scale,
            );
            if let Some(label) = &dr.label {
                draw_badge_pill(
                    &mut pixmap,
                    &mut texts,
                    dr.to_x - ox + 14.0 * scale,
                    dr.to_y - oy + 14.0 * scale,
                    label,
                    (22, 26, 36, alpha),
                    scale,
                );
            }
        }

        // 4. Click ripples
        for rp in &self.ripples {
            let p = (now_ms.saturating_sub(rp.born_ms) as f32 / rp.ttl_ms as f32).clamp(0.0, 1.0);
            let ease = 1.0 - (1.0 - p) * (1.0 - p);
            let radius = (6.0 + ease * 26.0) * scale;
            let alpha = ((1.0 - p) * rp.color_rgba.3 as f32) as u8;
            let cx = rp.x - ox;
            let cy = rp.y - oy;
            stroke_circle(
                &mut pixmap,
                cx,
                cy,
                radius,
                (rp.color_rgba.0, rp.color_rgba.1, rp.color_rgba.2, alpha),
                2.4 * scale,
            );
            if radius > 12.0 * scale {
                stroke_circle(
                    &mut pixmap,
                    cx,
                    cy,
                    radius * 0.55,
                    (rp.color_rgba.0, rp.color_rgba.1, rp.color_rgba.2, alpha / 2),
                    1.6 * scale,
                );
            }
        }

        // 5. Animated virtual cursor + action badge
        if self.cursor_visible {
            let cx = self.cursor_x.value - ox;
            let cy = self.cursor_y.value - oy;
            if let Some(label) = &self.cursor_label {
                draw_badge_pill(
                    &mut pixmap,
                    &mut texts,
                    cx + 18.0 * scale,
                    cy + 16.0 * scale,
                    label,
                    (22, 26, 36, 236),
                    scale,
                );
            }
            draw_virtual_cursor(&mut pixmap, cx, cy, scale);
        }

        OverlayFrame {
            origin_x,
            origin_y,
            width: w,
            height: h,
            pixmap,
            texts,
        }
    }
}

fn fade_alpha(now_ms: u64, born_ms: u64, expires_ms: u64) -> f32 {
    let in_t = (now_ms.saturating_sub(born_ms) as f32 / 140.0).clamp(0.0, 1.0);
    let rem = expires_ms.saturating_sub(now_ms);
    let out_t = if rem < 280 {
        (rem as f32 / 280.0).clamp(0.0, 1.0)
    } else {
        1.0
    };
    in_t.min(out_t)
}

fn rounded_rect_path(r: Rect, rad: f32) -> Option<tiny_skia::Path> {
    if r.w <= 0.0 || r.h <= 0.0 {
        return None;
    }
    let rad = rad.min(r.w * 0.5).min(r.h * 0.5).max(0.0);
    let k = 0.5522848 * rad;
    let mut pb = PathBuilder::new();
    let (x0, y0, x1, y1) = (r.x, r.y, r.x + r.w, r.y + r.h);
    pb.move_to(x0 + rad, y0);
    pb.line_to(x1 - rad, y0);
    pb.cubic_to(x1 - rad + k, y0, x1, y0 + rad - k, x1, y0 + rad);
    pb.line_to(x1, y1 - rad);
    pb.cubic_to(x1, y1 - rad + k, x1 - rad + k, y1, x1 - rad, y1);
    pb.line_to(x0 + rad, y1);
    pb.cubic_to(x0 + rad - k, y1, x0, y1 - rad + k, x0, y1 - rad);
    pb.line_to(x0, y0 + rad);
    pb.cubic_to(x0, y0 + rad - k, x0 + rad - k, y0, x0 + rad, y0);
    pb.close();
    pb.finish()
}

fn fill_rounded_rect(pixmap: &mut Pixmap, rect: Rect, rad: f32, rgba: (u8, u8, u8, u8)) {
    if let Some(path) = rounded_rect_path(rect, rad) {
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

fn stroke_rounded_rect(
    pixmap: &mut Pixmap,
    rect: Rect,
    rad: f32,
    rgba: (u8, u8, u8, u8),
    width: f32,
) {
    if let Some(path) = rounded_rect_path(rect, rad) {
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

fn stroke_circle(
    pixmap: &mut Pixmap,
    cx: f32,
    cy: f32,
    radius: f32,
    rgba: (u8, u8, u8, u8),
    width: f32,
) {
    if let Some(path) = PathBuilder::from_circle(cx, cy, radius) {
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

fn draw_arrow(
    pixmap: &mut Pixmap,
    from: (f32, f32),
    to: (f32, f32),
    rgba: (u8, u8, u8, u8),
    width: f32,
    scale: f32,
) {
    let (x0, y0) = from;
    let (x1, y1) = to;
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len = (dx * dx + dy * dy).sqrt();
    if len < 4.0 {
        return;
    }
    let ux = dx / len;
    let uy = dy / len;
    let head = (12.0 * scale).min(len * 0.45);
    let wing = 6.5 * scale;
    let bx = x1 - ux * head;
    let by = y1 - uy * head;
    let px = -uy * wing;
    let py = ux * wing;

    let mut pb = PathBuilder::new();
    pb.move_to(x0, y0);
    pb.line_to(x1, y1);
    pb.move_to(bx + px, by + py);
    pb.line_to(x1, y1);
    pb.line_to(bx - px, by - py);
    if let Some(path) = pb.finish() {
        let mut paint = Paint::default();
        paint.set_color(Color::from_rgba8(rgba.0, rgba.1, rgba.2, rgba.3));
        paint.anti_alias = true;
        let stroke = Stroke {
            width,
            line_cap: LineCap::Round,
            line_join: LineJoin::Round,
            ..Stroke::default()
        };
        pixmap.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
    }
}

fn draw_virtual_cursor(pixmap: &mut Pixmap, x: f32, y: f32, scale: f32) {
    // 热点必须与实际动作重合。靠近右边、下边时只翻转箭身，避免光标被桌面边缘裁掉。
    let size = 1.3 * scale;
    let dx = if x + 16.0 * size > pixmap.width() as f32 {
        -size
    } else {
        size
    };
    let dy = if y + 23.0 * size > pixmap.height() as f32 {
        -size
    } else {
        size
    };
    let mut pb = PathBuilder::new();
    pb.move_to(x, y);
    pb.line_to(x, y + 19.0 * dy);
    pb.line_to(x + 4.8 * dx, y + 14.5 * dy);
    pb.line_to(x + 9.2 * dx, y + 21.0 * dy);
    pb.line_to(x + 12.2 * dx, y + 19.2 * dy);
    pb.line_to(x + 8.0 * dx, y + 13.0 * dy);
    pb.line_to(x + 14.0 * dx, y + 13.0 * dy);
    pb.close();
    if let Some(path) = pb.finish() {
        let mut outline = Paint::default();
        outline.set_color(Color::from_rgba8(13, 32, 66, 215));
        outline.anti_alias = true;
        let mut stroke = Stroke {
            width: 4.0 * scale,
            line_join: LineJoin::Round,
            ..Stroke::default()
        };
        pixmap.stroke_path(&path, &outline, &stroke, Transform::identity(), None);
        let mut fill = Paint::default();
        fill.set_color(Color::from_rgba8(32, 126, 255, 255));
        fill.anti_alias = true;
        pixmap.fill_path(&path, &fill, FillRule::Winding, Transform::identity(), None);
        outline.set_color(Color::from_rgba8(255, 255, 255, 255));
        stroke.width = 2.0 * scale;
        pixmap.stroke_path(&path, &outline, &stroke, Transform::identity(), None);
    }
}

fn draw_badge_pill(
    pixmap: &mut Pixmap,
    texts: &mut Vec<TextRun>,
    x: f32,
    y: f32,
    label: &str,
    bg: (u8, u8, u8, u8),
    scale: f32,
) {
    // 中文动作标签至少要为每个全角字留出一个字号，避免四字短标签也被 GDI 截断。
    let font_px = 11.5;
    let text_w: f32 = label
        .chars()
        .take(32)
        .map(|c| if c.is_ascii() { 10.0 } else { font_px + 1.0 })
        .sum();
    let est_w = (text_w + 18.0).clamp(52.0, 260.0) * scale;
    let h = 22.0 * scale;
    // 靠近右下边缘时向左上折返，避免动作标签落在虚拟屏幕之外。
    let fit = |pos: f32, extent: f32, limit: f32| {
        let edge = (limit - extent).max(0.0);
        let pos = if pos > edge {
            pos - extent - 34.0 * scale
        } else {
            pos
        };
        pos.clamp(0.0, edge)
    };
    let rect = Rect {
        x: fit(x, est_w, pixmap.width() as f32),
        y: fit(y, h, pixmap.height() as f32),
        w: est_w,
        h,
    };
    fill_rounded_rect(pixmap, rect, h * 0.5, bg);
    stroke_rounded_rect(pixmap, rect, h * 0.5, (255, 255, 255, 70), 1.0 * scale);
    texts.push(TextRun {
        rect: Rect {
            x: rect.x + 8.0 * scale,
            y: rect.y,
            w: (rect.w - 16.0 * scale).max(20.0),
            h: rect.h,
        },
        text: label.to_string(),
        color_rgb: (248, 250, 252),
        font_px: font_px * scale,
        bold: true,
        center: true,
    });
}

#[cfg(windows)]
pub mod win_overlay {
    use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
    use std::time::{Duration, Instant};

    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW,
        SelectObject, SetBkMode, SetTextColor, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS,
        DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT,
        DT_SINGLELINE, DT_VCENTER, FF_SWISS, FW_NORMAL, FW_SEMIBOLD, OUT_DEFAULT_PRECIS,
        TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::HiDpi::{
        GetDpiForWindow, SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT,
        DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetSystemMetrics,
        PeekMessageW, RegisterClassW, SetWindowDisplayAffinity, SetWindowPos, ShowWindow,
        UpdateLayeredWindow, HTTRANSPARENT, HWND_TOPMOST, MA_NOACTIVATE, MSG, PM_REMOVE,
        SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, ULW_ALPHA, WDA_EXCLUDEFROMCAPTURE,
        WM_MOUSEACTIVATE, WM_NCHITTEST, WM_QUIT, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    use super::{OverlayEventPayload, OverlayFrame, OverlayState};

    // Broker 的点位是物理像素，仅为覆盖层切换 DPI 上下文，避免改变灵动岛的位置与输入法布局。
    struct PhysicalPixels(DPI_AWARENESS_CONTEXT);

    impl PhysicalPixels {
        fn enter() -> Self {
            Self(unsafe {
                SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
            })
        }
    }

    impl Drop for PhysicalPixels {
        fn drop(&mut self) {
            if self.0 != DPI_AWARENESS_CONTEXT::default() {
                unsafe {
                    SetThreadDpiAwarenessContext(self.0);
                }
            }
        }
    }

    /// 主会话只创建透明绘制窗口，绝不创建输入框、焦点窗口、键盘钩子或麦克风。
    pub fn spawn_passive_overlay() -> std::io::Result<SyncSender<OverlayEventPayload>> {
        let (tx, rx) = mpsc::sync_channel(64);
        std::thread::Builder::new()
            .name("lcode-dive-overlay".into())
            .spawn(move || {
                let Some(mut window) = Win32ScreenOverlay::create() else {
                    return;
                };
                let mut state = OverlayState::new();
                let start = Instant::now();
                let mut last = start;
                let mut msg = MSG::default();
                loop {
                    let timeout = if state.is_empty() { 250 } else { 16 };
                    let next = rx.recv_timeout(Duration::from_millis(timeout));
                    while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() } {
                        if msg.message == WM_QUIT {
                            return;
                        }
                        unsafe {
                            DispatchMessageW(&msg);
                        }
                    }
                    let now = Instant::now();
                    let now_ms = now.duration_since(start).as_millis() as u64;
                    match next {
                        Ok(event) => {
                            state.apply_event(event, now_ms);
                            for event in rx.try_iter().take(63) {
                                state.apply_event(event, now_ms);
                            }
                        }
                        Err(RecvTimeoutError::Disconnected) => return,
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                    let dt = now.duration_since(last).as_secs_f32().min(0.05);
                    last = now;
                    if state.tick(dt, now_ms) {
                        window.present_state(&state, now_ms);
                    } else {
                        window.hide();
                    }
                }
            })?;
        Ok(tx)
    }

    unsafe extern "system" fn overlay_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
            WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub struct Win32ScreenOverlay {
        hwnd: isize,
        visible: bool,
    }

    impl Win32ScreenOverlay {
        pub fn create() -> Option<Self> {
            let _dpi = PhysicalPixels::enter();
            unsafe {
                let hinstance = GetModuleHandleW(None).ok()?;
                let class_name = w!("LCodeDiveClickThroughOverlayClass");
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(overlay_wnd_proc),
                    hInstance: hinstance.into(),
                    lpszClassName: class_name,
                    ..Default::default()
                };
                let _ = RegisterClassW(&wc);
                let (vx, vy, vw, vh) = virtual_screen_bounds();
                let ex = WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOOLWINDOW
                    | WS_EX_TOPMOST
                    | WS_EX_NOACTIVATE;
                let hwnd = CreateWindowExW(
                    ex,
                    class_name,
                    w!("LCode Dive Overlay"),
                    WS_POPUP,
                    vx,
                    vy,
                    vw,
                    vh,
                    None,
                    None,
                    Some(hinstance.into()),
                    None,
                )
                .ok()?;
                // 截图隐身：保证 CUA 模型截屏永远不会被叠加层污染。
                let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
                Some(Self {
                    hwnd: hwnd.0 as isize,
                    visible: false,
                })
            }
        }

        pub fn present_state(&mut self, state: &OverlayState, now_ms: u64) {
            let _dpi = PhysicalPixels::enter();
            let scale = (unsafe { GetDpiForWindow(HWND(self.hwnd as *mut _)) } as f32 / 96.0)
                .clamp(1.0, 3.0);
            let (x, y, w, h) = state.paint_bounds(virtual_screen_bounds(), scale);
            self.present(&state.render(x, y, w, h, scale, now_ms));
        }

        pub fn hide(&mut self) {
            if !self.visible {
                return;
            }
            self.visible = false;
            unsafe {
                let _ = ShowWindow(HWND(self.hwnd as *mut _), SW_HIDE);
            }
        }

        pub fn present(&mut self, frame: &OverlayFrame) {
            let hwnd = HWND(self.hwnd as *mut _);
            let w = frame.width;
            let h = frame.height;
            unsafe {
                let hdc_mem = CreateCompatibleDC(None);
                if hdc_mem.is_invalid() {
                    return;
                }
                let bmi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
                let Ok(hbm) =
                    CreateDIBSection(Some(hdc_mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
                else {
                    let _ = DeleteDC(hdc_mem);
                    return;
                };
                let old_bm = SelectObject(hdc_mem, hbm.into());
                if !bits.is_null() {
                    let pixel_count = (w * h) as usize;
                    let dst = std::slice::from_raw_parts_mut(bits.cast::<u8>(), pixel_count * 4);
                    let src = frame.pixmap.data();
                    for i in 0..pixel_count {
                        dst[i * 4] = src[i * 4 + 2];
                        dst[i * 4 + 1] = src[i * 4 + 1];
                        dst[i * 4 + 2] = src[i * 4];
                        dst[i * 4 + 3] = src[i * 4 + 3];
                    }
                }
                let _ = SetBkMode(hdc_mem, TRANSPARENT);
                for run in &frame.texts {
                    let weight = if run.bold {
                        FW_SEMIBOLD.0 as i32
                    } else {
                        FW_NORMAL.0 as i32
                    };
                    let font = CreateFontW(
                        -(run.font_px.round() as i32),
                        0,
                        0,
                        0,
                        weight,
                        0,
                        0,
                        0,
                        DEFAULT_CHARSET,
                        OUT_DEFAULT_PRECIS,
                        CLIP_DEFAULT_PRECIS,
                        CLEARTYPE_QUALITY,
                        (DEFAULT_PITCH.0 | FF_SWISS.0) as u32,
                        w!("Microsoft YaHei UI"),
                    );
                    let old_font = SelectObject(hdc_mem, font.into());
                    let (r, g, b) = run.color_rgb;
                    let _ = SetTextColor(
                        hdc_mem,
                        COLORREF((r as u32) | ((g as u32) << 8) | ((b as u32) << 16)),
                    );
                    let mut wide: Vec<u16> = run.text.encode_utf16().collect();
                    let mut rect = RECT {
                        left: run.rect.x.round() as i32,
                        top: run.rect.y.round() as i32,
                        right: (run.rect.x + run.rect.w).round() as i32,
                        bottom: (run.rect.y + run.rect.h).round() as i32,
                    };
                    let flags = if run.center {
                        DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS
                    } else {
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS
                    };
                    let _ = DrawTextW(hdc_mem, &mut wide, &mut rect, flags);
                    SelectObject(hdc_mem, old_font);
                    let _ = DeleteObject(font.into());
                }
                if !bits.is_null() {
                    let pixel_count = (w * h) as usize;
                    let dst = std::slice::from_raw_parts_mut(bits.cast::<u8>(), pixel_count * 4);
                    let src = frame.pixmap.data();
                    for i in 0..pixel_count {
                        let orig_a = src[i * 4 + 3];
                        if orig_a > 0 && dst[i * 4 + 3] == 0 {
                            let a = orig_a as u16;
                            dst[i * 4] = ((dst[i * 4] as u16 * a) / 255) as u8;
                            dst[i * 4 + 1] = ((dst[i * 4 + 1] as u16 * a) / 255) as u8;
                            dst[i * 4 + 2] = ((dst[i * 4 + 2] as u16 * a) / 255) as u8;
                            dst[i * 4 + 3] = orig_a;
                        }
                    }
                }
                let dst_pt = POINT {
                    x: frame.origin_x,
                    y: frame.origin_y,
                };
                let size = SIZE { cx: w, cy: h };
                let src_pt = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                let _ = UpdateLayeredWindow(
                    hwnd,
                    None,
                    Some(&dst_pt),
                    Some(&size),
                    Some(hdc_mem),
                    Some(&src_pt),
                    COLORREF(0),
                    Some(&blend),
                    ULW_ALPHA,
                );
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    frame.origin_x,
                    frame.origin_y,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                SelectObject(hdc_mem, old_bm);
                let _ = DeleteObject(hbm.into());
                let _ = DeleteDC(hdc_mem);
                self.visible = true;
            }
        }
    }

    impl Drop for Win32ScreenOverlay {
        fn drop(&mut self) {
            unsafe {
                let _ = DestroyWindow(HWND(self.hwnd as *mut _));
            }
        }
    }

    #[test]
    fn native_overlay_stays_hidden_and_refuses_activation_and_hit_testing() {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, IsWindowVisible, SendMessageW, GWL_EXSTYLE,
        };

        let overlay = Win32ScreenOverlay::create().expect("hidden overlay");
        let hwnd = HWND(overlay.hwnd as *mut _);
        unsafe {
            assert!(!IsWindowVisible(hwnd).as_bool());
            let flags = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            for style in [
                WS_EX_TRANSPARENT,
                WS_EX_NOACTIVATE,
                WS_EX_LAYERED,
                WS_EX_TOOLWINDOW,
            ] {
                assert_ne!(flags & style.0, 0);
            }
            assert_eq!(
                SendMessageW(hwnd, WM_NCHITTEST, None, None).0,
                HTTRANSPARENT as isize
            );
            assert_eq!(
                SendMessageW(hwnd, WM_MOUSEACTIVATE, None, None).0,
                MA_NOACTIVATE as isize
            );
        }
    }

    fn virtual_screen_bounds() -> (i32, i32, i32, i32) {
        unsafe {
            let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let w = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let h = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
            (x, y, w, h)
        }
    }
}
