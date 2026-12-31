//! Logical coordinates shared by artwork, native text and hit targets.
use super::{fill_rounded, orb, status_label, HitRegion, NotchHit, Palette, Rect, TextRun};
use crate::{protocol::ProgressPhase, state::MinimalShellState};
use tiny_skia::Pixmap;

pub(super) fn listening(s: &MinimalShellState) -> bool {
    s.continuous_listening || s.active_dictation.is_some() || s.voice_finishing
}

fn busy(s: &MinimalShellState) -> bool {
    s.has_stoppable_work() || s.phase == ProgressPhase::Running
}

fn interim(s: &MinimalShellState) -> Option<&str> {
    s.active_dictation
        .as_ref()
        .map(|d| d.interim_preview.trim())
        .filter(|line| !line.is_empty())
}

fn caption(s: &MinimalShellState) -> Option<&str> {
    interim(s).or(s.last_status_notice.as_deref()).or_else(|| {
        s.last_voice_text
            .as_deref()
            .filter(|text| !text.is_empty() && !s.voice_speaking)
    })
}

pub(super) fn compact_width(s: &MinimalShellState) -> f32 {
    if s.pending_approval.is_some() {
        return super::EXPANDED_W;
    }
    if s.cua_turn.is_some() {
        // 停止和接管并排时仍要能完整展示未确认提示。
        return 390.;
    }
    if listening(s) {
        if busy(s) {
            390.
        } else {
            super::COMPACT_W
        }
    } else if busy(s) || s.last_dictation_error.is_some() || s.last_status_notice.is_some() {
        308.
    } else {
        240.
    }
}

type Ink = (u8, u8, u8);
pub(super) struct Surface<'a> {
    pub pixels: &'a mut Pixmap,
    pub hits: &'a mut Vec<HitRegion>,
    pub texts: &'a mut Vec<TextRun>,
    pub palette: Palette,
    pub scale: f32,
    pub hover: NotchHit,
    pub phase: f32,
}

fn area(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect { x, y, w, h }
}

impl Surface<'_> {
    fn hit(&mut self, hit: NotchHit, rect: Rect) {
        self.hits.push(HitRegion {
            hit,
            rect: rect.scaled(self.scale),
        });
    }
    fn label(&mut self, rect: Rect, text: &str, ink: Ink, size: f32, bold: bool, center: bool) {
        if rect.w <= 0. {
            return;
        }
        self.texts.push(TextRun {
            rect: rect.scaled(self.scale),
            text: text.to_string(),
            color_rgb: ink,
            font_px: size * self.scale,
            bold,
            center,
        });
    }
    fn button(&mut self, rect: Rect, hit: NotchHit, label: &str, primary: bool) {
        let p = self.palette;
        let bg = if primary {
            p.accent
        } else if self.hover == hit {
            p.surface_hover
        } else {
            p.surface
        };
        fill_rounded(
            self.pixels,
            rect.scaled(self.scale),
            rect.h * 0.5 * self.scale,
            bg,
        );
        self.hit(hit, rect);
        self.label(
            rect,
            label,
            if primary { p.btn_fg } else { p.fg },
            12.,
            true,
            true,
        );
    }
    fn ball(&mut self, x: f32, y: f32, r: f32, live: bool) {
        orb::draw(
            self.pixels,
            x * self.scale,
            y * self.scale,
            r * self.scale,
            self.palette,
            live.then_some(self.phase),
        );
    }
    pub(super) fn idle(&mut self, shell: Rect, zh: bool) {
        // 悬停从正中向两侧展开，按钮只在尺寸足够时出现，避免过渡帧把单击开麦变成打开编辑器。
        let cx = shell.x + shell.w / 2.;
        let cy = shell.y + shell.h / 2.;
        let pad = shell.h.min(48.);
        self.ball(cx, cy, 21.5, false);
        // 浮动位置按窗口左边缘锚定时球心会移动，过渡到展开按钮出现前，原点击位置仍可开麦。
        if shell.w > 172. || shell.h > 56. {
            return;
        }
        if shell.w < 155. {
            self.hit(NotchHit::Mic, shell);
            return;
        }
        self.hit(NotchHit::Mic, area(cx - pad / 2., cy - pad / 2., pad, pad));
        let side = (shell.w - 54.) / 2. - 6.;
        let left = area(cx - side - 27., cy - 16., side, 32.);
        self.label(
            left,
            if zh { "说话" } else { "Talk" },
            self.palette.fg,
            12.,
            true,
            true,
        );
        self.hit(NotchHit::Mic, left);
        self.button(
            area(cx + 27., cy - 16., side, 32.),
            NotchHit::ToggleExpand,
            if zh { "展开" } else { "Open" },
            false,
        );
    }
    fn headline(&mut self, s: &MinimalShellState, rect: Rect, levels: &[f32; 12], expanded: bool) {
        let p = self.palette;
        let live = listening(s);
        let zh = s.is_zh();
        let cy = rect.y + rect.h / 2.;
        let orb_x = rect.x + 20.;
        self.ball(orb_x, cy, if expanded { 17. } else { 19.5 }, live);
        self.hit(NotchHit::Mic, area(rect.x, cy - 21., 42., 42.));
        let wave = live && rect.w > 196.;
        if wave {
            orb::waveform(self.pixels, levels, rect.x + 50., cy, self.scale, p);
        }
        let offset = if wave { 108. } else { 51. };
        let x = rect.x + offset;
        let w = rect.w - offset;
        let (primary, secondary) = if let Some(status) = s.stop_caption() {
            (status.to_owned(), None)
        } else if live {
            let title = match (s.voice_finishing, s.voice_speaking, busy(s), zh) {
                (true, _, _, true) => "转写中…",
                (true, _, _, false) => "Transcribing…",
                (_, true, _, true) => "正在听你说",
                (_, true, _, false) => "Listening…",
                (_, _, true, true) => "执行中 · 可插话",
                (_, _, true, false) => "Working · Listening",
                (_, _, _, true) => "聆听中",
                _ => "Listening",
            };
            (title.to_owned(), caption(s))
        } else if let Some(error) = s
            .last_dictation_error
            .as_deref()
            .or(s.last_status_notice.as_deref())
        {
            (error.to_owned(), None)
        } else if expanded
            && !busy(s)
            && matches!(s.phase, ProgressPhase::Idle | ProgressPhase::Completed)
        {
            (
                if zh { "随时吩咐" } else { "Ready to help" }.to_owned(),
                caption(s).or(Some(if zh {
                    "直接打字或说话，自动处理"
                } else {
                    "Type or speak naturally"
                })),
            )
        } else {
            (
                status_label(s),
                if busy(s) {
                    s.tool_summary.as_deref()
                } else {
                    caption(s)
                },
            )
        };
        let ink = if !live && s.last_dictation_error.is_some() {
            (p.danger.0, p.danger.1, p.danger.2)
        } else {
            p.fg
        };
        if let Some(line) = secondary.filter(|line| !line.is_empty() && *line != primary) {
            let title_x = if expanded {
                // 展开态主标题前绘制状态圆点（就绪绿 / 运行或聆听紫 / 错误红）
                let dot_rgba = if s.last_dictation_error.is_some() {
                    p.danger
                } else if live || busy(s) {
                    (139, 92, 246, 255)
                } else {
                    (16, 185, 129, 255)
                };
                fill_rounded(
                    self.pixels,
                    area(x, cy - 14.2, 6.5, 6.5).scaled(self.scale),
                    3.25 * self.scale,
                    dot_rgba,
                );
                x + 11.5
            } else {
                x
            };
            self.label(
                area(title_x, cy - 21., w - (title_x - x), 20.),
                &primary,
                ink,
                13.5,
                true,
                false,
            );
            self.label(area(x, cy, w, 19.), line, p.subtle, 11.5, false, false);
        } else {
            self.label(area(x, cy - 12., w, 24.), &primary, ink, 14., true, false);
        }
    }
    pub(super) fn compact(
        &mut self,
        s: &MinimalShellState,
        shell: Rect,
        levels: &[f32; 12],
        settled: bool,
    ) {
        let zh = s.is_zh();
        let live = listening(s);
        let cy = shell.y + shell.h / 2.;
        let mut edge = shell.x + shell.w - 10.;
        if settled {
            self.hit(NotchHit::ToggleExpand, shell);
        }
        // 接管保留任务。执行中的右侧方块始终停止整个任务，左侧麦克风可单独结束听写。
        if s.cua_turn.is_some() {
            let width = if zh { 54. } else { 76. };
            edge -= width;
            self.button(
                area(edge, cy - 16., width, 32.),
                NotchHit::Takeover,
                if zh { "接管" } else { "Take over" },
                false,
            );
            edge -= 6.;
        }
        if !live && s.has_stoppable_work() {
            edge -= 54.;
            self.button(
                area(edge, cy - 16., 54., 32.),
                NotchHit::Stop,
                if zh { "停止" } else { "Stop" },
                true,
            );
            edge -= 6.;
        }
        if live {
            edge -= 34.;
            let rect = area(edge, cy - 17., 34., 34.);
            let hit = if s.has_stoppable_work() {
                NotchHit::Stop
            } else {
                NotchHit::Mic
            };
            self.hit(hit, rect);
            let p = self.palette;
            let bg = if self.hover == hit {
                p.surface_hover
            } else {
                p.surface
            };
            fill_rounded(self.pixels, rect.scaled(self.scale), 17. * self.scale, bg);
            let ink = p.fg;
            fill_rounded(
                self.pixels,
                area(edge + 11., cy - 6., 12., 12.).scaled(self.scale),
                2.5 * self.scale,
                (ink.0, ink.1, ink.2, 255),
            );
        }
        if let Some(approval) = s.pending_approval.as_ref().filter(|_| settled) {
            // 操作描述不能被“正在操作电脑”或麦克风文案覆盖。详情仍可从标题展开。
            if live {
                edge -= 6.;
            }
            if approval.inline_decision_allowed() {
                edge -= 68.;
                self.button(
                    area(edge, cy - 16., 68., 32.),
                    NotchHit::ApproveOnce,
                    if zh { "允许一次" } else { "Allow" },
                    true,
                );
                edge -= 60.;
                self.button(
                    area(edge, cy - 16., 54., 32.),
                    NotchHit::DenyApproval,
                    if zh { "拒绝" } else { "Deny" },
                    false,
                );
            } else {
                edge -= 68.;
                self.button(
                    area(edge, cy - 16., 68., 32.),
                    NotchHit::OpenApproval,
                    if zh { "查看" } else { "Review" },
                    false,
                );
            }
            self.ball(shell.x + 28., cy, 19., live);
            self.hit(NotchHit::Mic, area(shell.x + 6., cy - 21., 42., 42.));
            let x = shell.x + 56.;
            let w = edge - x - 6.;
            let hint = match (live, zh) {
                (true, true) => "聆听中",
                (true, false) => "Listening",
                (false, true) => "等待确认",
                (false, false) => "Needs approval",
            };
            let offset = if live && s.stop_caption().is_none() {
                orb::waveform(self.pixels, levels, x, cy - 12., self.scale, self.palette);
                55.
            } else {
                0.
            };
            self.label(
                area(x + offset, cy - 21., w - offset, 18.),
                s.stop_caption().or_else(|| interim(s)).unwrap_or(hint),
                self.palette.subtle,
                11.5,
                false,
                false,
            );
            self.label(
                area(x, cy - 2., w, 21.),
                &approval.summary,
                self.palette.fg,
                13.,
                true,
                false,
            );
            return;
        }
        self.headline(
            s,
            area(shell.x + 8., cy - 24., edge - shell.x - 24., 48.),
            levels,
            false,
        );
    }

    pub(super) fn expanded(
        &mut self,
        s: &MinimalShellState,
        shell: Rect,
        levels: &[f32; 12],
    ) -> f32 {
        let zh = s.is_zh();
        let x = shell.x + 14.;
        let y = shell.y;
        self.hit(NotchHit::DragBar, area(x, y + 4., shell.w - 28., 46.));
        self.headline(s, area(x, y + 5., shell.w - 166., 44.), levels, true);
        self.button(
            area(x + shell.w - 153., y + 14., 26., 26.),
            NotchHit::NewSession,
            "+",
            false,
        );
        self.button(
            area(x + shell.w - 121., y + 14., 61., 26.),
            NotchHit::OpenSession,
            if zh { "主窗口" } else { "LCode" },
            false,
        );
        self.button(
            area(x + shell.w - 54., y + 14., 26., 26.),
            NotchHit::ToggleExpand,
            "–",
            false,
        );

        let cursor_y = y + 58.;
        super::reply_view::render_progress_card(
            s,
            x,
            cursor_y,
            shell.w - 28.,
            self.palette,
            self.scale,
            self.hover,
            self.pixels,
            self.hits,
            self.texts,
        )
    }
}
