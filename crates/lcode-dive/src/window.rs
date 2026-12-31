//! Native floating Dynamic Island window runtime for LCode Dive.
//!
//! Win32 layered window presentation and spring lifecycle adapted from BUADive
//! (commit ab3cfb13, The Unlicense): `crates/buadive-app/src/notch/windows.rs`.
//!
//! Contains zero global hotkey injection, zero OS input synthesis, zero UIA inspection,
//! and zero network clients. Communicates exclusively over the private stdio bridge.

use crate::notch_ui::{NotchDetail, NotchPlacement};

#[derive(Debug, Clone)]
pub struct WindowLaunchConfig {
    pub nonce: String,
    pub placement: NotchPlacement,
    pub always_on_top: bool,
    pub detail: NotchDetail,
    pub initial_pos: Option<(i32, i32)>,
}

#[cfg(windows)]
pub fn run_native_window_bridge(
    config: WindowLaunchConfig,
) -> std::io::Result<std::process::ExitCode> {
    win_impl::run(config)
}

#[cfg(not(windows))]
pub fn run_native_window_bridge(
    _config: WindowLaunchConfig,
) -> std::io::Result<std::process::ExitCode> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "native floating window backend is currently built for Windows; use --bridge-stdio on this platform",
    ))
}

#[cfg(windows)]
mod win_impl {
    mod drag;
    mod voice;
    use std::io::{self, BufRead, Write};
    use std::process::ExitCode;
    use std::sync::{mpsc, Mutex, OnceLock};
    use std::time::Instant;
    use voice::{handle_audio, on_voice_update, stop_mic_if_any, toggle_mic_capture};

    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW,
        GetDC, GetDeviceCaps, GetMonitorInfoW, MonitorFromPoint, ReleaseDC, SelectObject,
        SetBkMode, SetTextColor, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        BLENDFUNCTION, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH,
        DIB_RGB_COLORS, DT_CENTER, DT_END_ELLIPSIS, DT_LEFT, DT_SINGLELINE, DT_VCENTER, FF_SWISS,
        FW_NORMAL, FW_SEMIBOLD, LOGPIXELSX, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        OUT_DEFAULT_PRECIS, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos,
        GetMessageW, GetWindowRect, KillTimer, LoadCursorW, PostMessageW, PostQuitMessage,
        RegisterClassW, SetCursor, SetTimer, SetWindowDisplayAffinity, SetWindowPos, ShowWindow,
        SystemParametersInfoW, TranslateMessage, UpdateLayeredWindow, CS_HREDRAW, CS_VREDRAW,
        HWND_NOTOPMOST, HWND_TOPMOST, IDC_ARROW, IDC_HAND, IDC_IBEAM, MA_NOACTIVATE, MSG,
        SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, ULW_ALPHA, WDA_EXCLUDEFROMCAPTURE, WM_ACTIVATE,
        WM_APP, WM_CANCELMODE, WM_CAPTURECHANGED, WM_CHAR, WM_DESTROY, WM_KEYDOWN, WM_LBUTTONDOWN,
        WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_SETCURSOR, WM_TIMER,
        WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    use super::WindowLaunchConfig;
    use crate::audio::{
        start_default_mic_capture, CaptureEvent, MicCaptureHandle, SpeechEndpointDetector,
        VadDecision,
    };
    use crate::native_input::{
        focus, NativeInputOverlay, WM_INPUT_CHANGED, WM_INPUT_ESCAPE, WM_INPUT_SUBMIT,
    };
    use crate::notch_ui::{
        render_island, reply_scroll_bounds, target_logical_size, IslandMode, IslandMotion,
        NotchDetail, NotchFrame, NotchHit, NotchPlacement, IDLE_H, IDLE_W,
    };
    use crate::overlay::win_overlay::Win32ScreenOverlay;
    use crate::overlay::OverlayState;
    use crate::protocol::{
        parse_host_to_assistant_line, ApprovalDecision, AssistantMode, AssistantToHostMessage,
        BridgeErrorCode, HostToAssistantMessage, ModelSelectionRef, NavDestination, ProgressPhase,
        ShortcutActionKind, SubmitAckStatus, TargetPreviewMode, TargetScope, TargetWindowHandle,
        MAX_CONTROL_FRAME_BYTES,
    };
    use crate::state::{LocalVoiceReflex, MinimalShellState};

    const WM_BRIDGE_EVENT: u32 = WM_APP + 1;
    const WM_AUDIO_EVENT: u32 = WM_APP + 2;
    const TIMER_ANIM_ID: usize = 1;
    const TIMER_KEEPALIVE_ID: usize = 2;
    const TIMER_HOVER_CHECK_ID: usize = 3;
    const VK_BACK: usize = 0x08;
    const VK_RETURN: usize = 0x0D;
    const VK_ESCAPE: usize = 0x1B;

    enum BridgeInput {
        Frame(Box<HostToAssistantMessage>),
        Invalid {
            code: BridgeErrorCode,
            message: String,
        },
        Eof,
    }

    struct WindowRuntime {
        state: MinimalShellState,
        mode: IslandMode,
        motion: IslandMotion,
        last_tick: Instant,
        anim_running: bool,
        hovered_window: bool,
        hovered_hit: NotchHit,
        scale: f32,
        placement: NotchPlacement,
        always_on_top: bool,
        detail: NotchDetail,
        waveform_bars: [f32; 12],
        last_frame: Option<NotchFrame>,
        input_overlay: Option<NativeInputOverlay>,
        overlay_state: OverlayState,
        screen_overlay: Option<Win32ScreenOverlay>,
        start_instant: Instant,
        last_synced_draft_ver: u64,
        mic: Option<MicCaptureHandle>,
        vad: SpeechEndpointDetector,
        conversation: crate::audio::ConversationBuffer,
        approval_at_onset: Option<String>,
        pending_approval_by_sentence: std::collections::VecDeque<Option<String>>,
        active_attempt_id: Option<String>,
        req_counter: u64,
        press: Option<drag::Press>,
        pos: (i32, i32),
        bridge_rx: mpsc::Receiver<BridgeInput>,
        stdout_tx: mpsc::Sender<AssistantToHostMessage>,
    }

    static RUNTIME: OnceLock<Mutex<Option<WindowRuntime>>> = OnceLock::new();

    fn runtime_slot() -> &'static Mutex<Option<WindowRuntime>> {
        RUNTIME.get_or_init(|| Mutex::new(None))
    }

    fn detect_dpi_scale() -> f32 {
        unsafe {
            let hdc = GetDC(None);
            if hdc.is_invalid() {
                return 1.0;
            }
            let dpi = GetDeviceCaps(Some(hdc), LOGPIXELSX);
            let _ = ReleaseDC(None, hdc);
            if dpi > 0 {
                (dpi as f32 / 96.0).clamp(1.0, 2.5)
            } else {
                1.0
            }
        }
    }

    fn work_area() -> RECT {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 1280,
            bottom: 800,
        };
        unsafe {
            let _ = SystemParametersInfoW(
                SPI_GETWORKAREA,
                0,
                Some((&mut rect as *mut RECT).cast()),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            );
        }
        rect
    }

    fn work_area_for_point(x: i32, y: i32) -> RECT {
        unsafe {
            let hmon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
            if !hmon.is_invalid() {
                let mut info = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetMonitorInfoW(hmon, &mut info).as_bool() {
                    return info.rcWork;
                }
            }
        }
        work_area()
    }

    fn anchored_origin(
        area: RECT,
        w: i32,
        h: i32,
        shadow_pad: i32,
        placement: NotchPlacement,
        scale: f32,
    ) -> (i32, i32) {
        let cx = area.left + ((area.right - area.left) - w) / 2;
        let top_gap = (8.0 * scale).round() as i32;
        let bot_gap = (12.0 * scale).round() as i32;
        match placement {
            NotchPlacement::Top => (cx, area.top + top_gap - shadow_pad),
            NotchPlacement::Bottom => (cx, area.bottom - h - bot_gap + shadow_pad),
            NotchPlacement::Floating => (cx, area.top + (64.0 * scale).round() as i32 - shadow_pad),
        }
    }

    fn clamp_origin(area: RECT, x: i32, y: i32, w: i32, h: i32, shadow_pad: i32) -> (i32, i32) {
        let min_x = area.left - shadow_pad;
        let max_x = (area.right - w + shadow_pad).max(min_x);
        let min_y = area.top - shadow_pad;
        let max_y = (area.bottom - h + shadow_pad).max(min_y);
        (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
    }

    fn next_req_id(rt: &mut WindowRuntime, prefix: &str) -> String {
        rt.req_counter += 1;
        format!("{prefix}-{}-{}", std::process::id(), rt.req_counter)
    }

    fn flush_to_stdout(rt: &mut WindowRuntime) {
        while let Some(msg) = rt.state.drain_next_outbound() {
            // 等提交成功回执才折叠会让 Host 先看到编辑框。仅在准入成功后、写出前归还焦点。
            if matches!(
                msg,
                AssistantToHostMessage::Submit { .. }
                    | AssistantToHostMessage::TargetPreviewRequest { .. }
            ) {
                focus::release();
            }
            let _ = rt.stdout_tx.send(msg);
        }
    }

    fn has_active_activity(state: &MinimalShellState) -> bool {
        state.active_dictation.is_some()
            || state.continuous_listening
            || state.last_dictation_error.is_some()
            || state.showing_interruption()
            // 结束录音后才抵达的目标拒绝也要可见，否则会直接缩回无文字的小球。
            || (state.last_status_notice.is_some()
                && matches!(state.last_submit_status,Some(SubmitAckStatus::Rejected | SubmitAckStatus::Unknown)))
            || state.has_stoppable_work()
            || state.pending_approval.is_some()
            || state.phase == ProgressPhase::Running
            || state.phase == ProgressPhase::WaitingApproval
    }

    fn collapse_target(state: &MinimalShellState) -> IslandMode {
        if has_active_activity(state) {
            IslandMode::Compact
        } else {
            IslandMode::Idle
        }
    }

    fn ensure_anim_timer(hwnd: HWND, rt: &mut WindowRuntime) {
        if !rt.anim_running {
            rt.last_tick = Instant::now();
            rt.anim_running = true;
            unsafe {
                let _ = SetTimer(Some(hwnd), TIMER_ANIM_ID, 16, None);
            }
        }
    }

    fn stop_anim_timer(hwnd: HWND, rt: &mut WindowRuntime) {
        if rt.anim_running {
            rt.anim_running = false;
            unsafe {
                let _ = KillTimer(Some(hwnd), TIMER_ANIM_ID);
            }
        }
    }

    fn submit_draft(hwnd: HWND, rt: &mut WindowRuntime) {
        if let Some(overlay) = &rt.input_overlay {
            let live = overlay.read_text();
            rt.state.set_draft(live);
            rt.last_synced_draft_ver = rt.state.draft_version;
        }
        let req = next_req_id(rt, "submit");
        match rt.state.queue_submit(req) {
            Ok(()) => {
                rt.state.last_status_notice = None;
                flush_to_stdout(rt);
            }
            Err(BridgeErrorCode::ModeNotAllowed) => {
                rt.state.last_status_notice = Some(if rt.state.is_zh() {
                    if rt.state.selected_mode != AssistantMode::Ask && !rt.state.target_confirmed {
                        "请先点击上方「确认」锁定目标窗口再发送".into()
                    } else {
                        "当前模式不可用，请检查 LCode 电脑控制设置".into()
                    }
                } else if rt.state.selected_mode != AssistantMode::Ask && !rt.state.target_confirmed
                {
                    "Confirm target window above before sending".into()
                } else {
                    "Current mode unavailable; check Computer Use settings".into()
                });
            }
            Err(BridgeErrorCode::InvalidFrame) => {
                rt.state.last_status_notice = Some(if rt.state.is_zh() {
                    "请先输入或听写内容后再发送".into()
                } else {
                    "Type or dictate a message first".into()
                });
            }
            Err(BridgeErrorCode::Busy | BridgeErrorCode::DuplicateRequest) => {
                rt.state.last_status_notice = Some(if rt.state.is_zh() {
                    "请求处理中，草稿已保留".into()
                } else {
                    "Request pending. Draft kept.".into()
                });
            }
            Err(_) => {
                rt.state.last_status_notice = Some(if rt.state.is_zh() {
                    "未连接到本地 LCode 会话，请从主窗口重新打开".into()
                } else {
                    "Not bound to a local LCode session".into()
                });
            }
        }
        ensure_anim_timer(hwnd, rt);
    }

    fn now_elapsed_ms(rt: &WindowRuntime) -> u64 {
        rt.start_instant.elapsed().as_millis() as u64
    }

    fn drain_and_render_overlay(rt: &mut WindowRuntime, dt: f32) -> bool {
        let now_ms = now_elapsed_ms(rt);
        if !rt.state.assistant_prefs.overlay_enabled {
            rt.state.pending_overlay_events.clear();
            rt.overlay_state.clear_all();
            if let Some(screen) = rt.screen_overlay.as_mut() {
                screen.hide();
            }
            return false;
        }
        while let Some(ev) = rt.state.pending_overlay_events.pop_front() {
            rt.overlay_state.apply_event(ev, now_ms);
        }
        let active = rt.overlay_state.tick(dt, now_ms);
        if let Some(screen) = rt.screen_overlay.as_mut() {
            if active {
                screen.present_state(&rt.overlay_state, now_ms);
            } else {
                screen.hide();
            }
        }
        active
    }

    fn sync_native_input(
        rt: &mut WindowRuntime,
        frame: &NotchFrame,
        win_x: i32,
        win_y: i32,
        activate: bool,
    ) {
        let (target_w, target_h) =
            target_logical_size(&rt.state, rt.mode, rt.detail, rt.hovered_window);
        let show_input = rt.mode == IslandMode::Expanded
            && !rt.state.model_picker_open
            && (rt.input_overlay.is_none()
                || ((rt.motion.width.value - target_w).abs() < 18.0
                    && (rt.motion.height.value - target_h).abs() < 16.0));
        let input_rect = frame.input_rect.filter(|_| show_input);
        if input_rect.is_none() {
            // 隐藏前先归还，避免 Windows 自动激活另一扇窗口。备用编辑也走同一条路径。
            focus::release();
        }
        let Some(overlay) = rt.input_overlay.as_mut() else {
            return;
        };
        if rt.last_synced_draft_ver != rt.state.draft_version {
            overlay.set_text(&rt.state.draft_text);
            rt.last_synced_draft_ver = rt.state.draft_version;
        }
        if let Some(ir) = input_rect {
            let font_px = (14.0 * rt.scale).round() as i32;
            overlay.apply_style(font_px, frame.input_bg_rgb, frame.input_fg_rgb);
            overlay.sync_bounds(
                win_x + ir.x.round() as i32,
                win_y + ir.y.round() as i32,
                ir.w.round() as i32,
                ir.h.round() as i32,
                true,
                rt.always_on_top,
                activate,
            );
            return;
        }
        overlay.sync_bounds(0, 0, 0, 0, false, rt.always_on_top, false);
    }

    fn floating_origin(
        rt: &WindowRuntime,
        area: RECT,
        frame: &NotchFrame,
        pos: (i32, i32),
    ) -> (i32, i32) {
        // 拖动和重绘使用相同的悬停预留宽度，防止松手后窗口在屏幕边缘跳位。
        let (w, h, pad) = (frame.width, frame.height, frame.shadow_pad_px);
        let hover_w = target_logical_size(&rt.state, IslandMode::Idle, rt.detail, true).0;
        let reserved = w.max((hover_w * rt.scale).round() as i32 + 2 * pad);
        let delta = reserved / 2 - w / 2;
        let (left, top) = clamp_origin(area, pos.0 - delta, pos.1, reserved, h, pad);
        (left + delta, top)
    }

    fn present_window(hwnd: HWND, rt: &mut WindowRuntime, activate_input: bool) {
        let has_native_input = rt.input_overlay.is_some();
        let frame = render_island(
            &rt.state,
            rt.mode,
            &rt.motion,
            rt.detail,
            &rt.waveform_bars,
            rt.hovered_hit,
            rt.scale,
            has_native_input,
        );
        let w = frame.width;
        let h = frame.height;
        let pad = frame.shadow_pad_px;
        let (x, y) = if rt.press.is_some() {
            rt.pos
        } else if rt.placement == NotchPlacement::Floating {
            // 浮动小球向两侧展开。按相邻帧的整数半宽重算，防止取整累积漂移或鼠标落到另一个按钮上。
            let center = rt.pos.0 + rt.last_frame.as_ref().map_or(w, |f| f.width) / 2;
            let area = work_area_for_point(center, rt.pos.1 + h / 2);
            floating_origin(rt, area, &frame, (center - w / 2, rt.pos.1))
        } else {
            let area = work_area();
            anchored_origin(area, w, h, pad, rt.placement, rt.scale)
        };
        rt.pos = (x, y);

        unsafe {
            let hdc_mem = CreateCompatibleDC(None);
            if hdc_mem.is_invalid() {
                rt.last_frame = Some(frame);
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
            let Ok(hbm) = CreateDIBSection(Some(hdc_mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
            else {
                let _ = DeleteDC(hdc_mem);
                rt.last_frame = Some(frame);
                return;
            };
            let old_bm = SelectObject(hdc_mem, hbm.into());

            if !bits.is_null() {
                let pixel_count = (w * h) as usize;
                let dst = std::slice::from_raw_parts_mut(bits.cast::<u8>(), pixel_count * 4);
                let src = frame.pixmap.data();
                // tiny-skia premultiplied RGBA -> Win32 premultiplied BGRA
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

            // 修复 GDI DrawTextW 在 32bpp DIB 上清零 alpha 通道的问题：恢复原背景 alpha 并保留清晰抗锯齿边缘。
            if !bits.is_null() {
                let pixel_count = (w * h) as usize;
                let dst = std::slice::from_raw_parts_mut(bits.cast::<u8>(), pixel_count * 4);
                let src = frame.pixmap.data();
                for i in 0..pixel_count {
                    let orig_a = src[i * 4 + 3];
                    if orig_a > 0 && dst[i * 4 + 3] == 0 {
                        let a = orig_a as u16;
                        // 对被 GDI 绘制的像素执行正确 premultiply（防止半透明背景上 RGB > Alpha 引起泛白）
                        dst[i * 4] = ((dst[i * 4] as u16 * a) / 255) as u8;
                        dst[i * 4 + 1] = ((dst[i * 4 + 1] as u16 * a) / 255) as u8;
                        dst[i * 4 + 2] = ((dst[i * 4 + 2] as u16 * a) / 255) as u8;
                        dst[i * 4 + 3] = orig_a;
                    }
                }
            }

            let dst_pt = POINT { x, y };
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
            let z_order = if rt.always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            let _ = SetWindowPos(
                hwnd,
                Some(z_order),
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            SelectObject(hdc_mem, old_bm);
            let _ = DeleteObject(hbm.into());
            let _ = DeleteDC(hdc_mem);
        }

        sync_native_input(rt, &frame, x, y, activate_input);
        rt.last_frame = Some(frame);
    }

    fn request_target_preview(rt: &mut WindowRuntime, mode: TargetPreviewMode, cycle_next: bool) {
        let selected_window = if cycle_next && rt.state.target_candidates.len() > 1 {
            let current = rt
                .state
                .selected_target
                .as_ref()
                .map(|t| (t.pid, t.window_id));
            let next_idx = rt
                .state
                .target_candidates
                .iter()
                .position(|c| Some((c.pid, c.window_id)) == current)
                .map_or(0, |i| (i + 1) % rt.state.target_candidates.len());
            rt.state
                .target_candidates
                .get(next_idx)
                .map(|c| TargetWindowHandle {
                    pid: c.pid,
                    window_id: c.window_id,
                })
        } else {
            None
        };
        let scope = if mode == TargetPreviewMode::Look {
            Some(TargetScope::Pointer)
        } else {
            Some(TargetScope::WindowSummary)
        };
        let req = next_req_id(rt, "preview");
        if rt
            .state
            .queue_target_preview_request(req, mode, scope, selected_window)
            .is_ok()
        {
            flush_to_stdout(rt);
        }
    }

    fn handle_click(hwnd: HWND, rt: &mut WindowRuntime, hit: NotchHit) {
        let mut activate_input = false;
        match hit {
            NotchHit::ToggleExpand => {
                rt.state.model_picker_open = false;
                if rt.mode == IslandMode::Expanded {
                    rt.mode = collapse_target(&rt.state);
                } else {
                    rt.mode = IslandMode::Expanded;
                }
            }
            NotchHit::ModeAuto => {
                rt.state.set_mode(AssistantMode::Auto);
                rt.state.last_status_notice = None;
            }
            NotchHit::ModeAsk => {
                rt.state.set_mode(AssistantMode::Ask);
                rt.state.last_status_notice = None;
            }
            NotchHit::ModeLook => {
                if rt.state.mode_allowed(AssistantMode::Look) {
                    rt.state.set_mode(AssistantMode::Look);
                    rt.state.last_status_notice = None;
                    if !rt.state.assistant_prefs.smooth_action_mode {
                        request_target_preview(rt, TargetPreviewMode::Look, false);
                    }
                }
            }
            NotchHit::ModeAct => {
                if rt.state.mode_allowed(AssistantMode::Act) {
                    rt.state.set_mode(AssistantMode::Act);
                    rt.state.last_status_notice = None;
                    if !rt.state.assistant_prefs.smooth_action_mode {
                        request_target_preview(rt, TargetPreviewMode::Act, false);
                    }
                }
            }
            NotchHit::ModeLookDisabled => {
                rt.state.explain_mode_unavailable(AssistantMode::Look);
            }
            NotchHit::ModeActDisabled => {
                rt.state.explain_mode_unavailable(AssistantMode::Act);
            }
            NotchHit::OpenComputerUseSettings => {
                let req = next_req_id(rt, "nav-cua");
                let _ = rt
                    .state
                    .queue_navigate(req, NavDestination::SettingsComputerUse);
                flush_to_stdout(rt);
            }
            NotchHit::PreviewTarget => match rt.state.selected_mode {
                AssistantMode::Look => request_target_preview(rt, TargetPreviewMode::Look, true),
                AssistantMode::Act => request_target_preview(rt, TargetPreviewMode::Act, true),
                AssistantMode::Ask | AssistantMode::Auto => {}
            },
            NotchHit::ConfirmTarget => {
                let _ = rt.state.confirm_selected_target();
            }
            NotchHit::ApproveOnce => {
                let req = next_req_id(rt, "approve-once");
                if rt
                    .state
                    .queue_resolve_approval(req, ApprovalDecision::AllowOnce)
                    .is_ok()
                {
                    flush_to_stdout(rt);
                }
            }
            NotchHit::DenyApproval => {
                let req = next_req_id(rt, "approve-deny");
                if rt
                    .state
                    .queue_resolve_approval(req, ApprovalDecision::Deny)
                    .is_ok()
                {
                    flush_to_stdout(rt);
                }
            }
            NotchHit::OpenApproval => {
                let req = next_req_id(rt, "nav-approval");
                let _ = rt.state.queue_navigate(req, NavDestination::Approval);
                flush_to_stdout(rt);
            }
            NotchHit::IslandBody | NotchHit::DragBar => return,
            NotchHit::OpenSession => {
                let req = next_req_id(rt, "nav-session");
                let _ = rt.state.queue_navigate(req, NavDestination::Session);
                flush_to_stdout(rt);
            }
            NotchHit::NewSession => {
                let req = next_req_id(rt, "reset-session");
                if rt.state.queue_reset_session(req).is_ok() {
                    stop_mic_if_any(rt, true);
                    flush_to_stdout(rt);
                }
            }
            NotchHit::ToggleModelPicker => {
                rt.state.toggle_model_picker();
            }
            NotchHit::SelectModelDefault => {
                let req = next_req_id(rt, "select-model");
                let _ = rt.state.queue_select_model(req, None);
                flush_to_stdout(rt);
            }
            NotchHit::SelectModelItem(idx) => {
                if let Some(opt) = rt.state.model_options.get(idx).cloned() {
                    let req = next_req_id(rt, "select-model");
                    let _ = rt.state.queue_select_model(
                        req,
                        Some(ModelSelectionRef {
                            provider_id: opt.provider_id,
                            model_id: opt.model_id,
                        }),
                    );
                    flush_to_stdout(rt);
                }
            }
            NotchHit::ModelProviderPrev => rt.state.cycle_model_provider(-1),
            NotchHit::ModelProviderNext => rt.state.cycle_model_provider(1),
            NotchHit::ModelVisionToggle => rt.state.toggle_model_vision(),
            NotchHit::ModelPickerScrollUp => {
                rt.state.scroll_model_picker(-3);
            }
            NotchHit::ModelPickerScrollDown => {
                rt.state.scroll_model_picker(3);
            }
            NotchHit::ReplyScrollUp => {
                let (total, visible) = reply_scroll_bounds(&rt.state);
                rt.state.scroll_reply(-4, total, visible);
            }
            NotchHit::ReplyScrollDown => {
                let (total, visible) = reply_scroll_bounds(&rt.state);
                rt.state.scroll_reply(4, total, visible);
            }
            NotchHit::ToggleReplyExpand => {
                rt.state.toggle_reply_expanded();
            }
            NotchHit::OpenModelSettings => {
                rt.state.model_picker_open = false;
                let req = next_req_id(rt, "nav-providers");
                let _ = rt
                    .state
                    .queue_navigate(req, NavDestination::SettingsProviders);
                flush_to_stdout(rt);
            }
            NotchHit::OpenVoiceSettings => {
                rt.state.model_picker_open = false;
                let req = next_req_id(rt, "nav-voice");
                let _ = rt.state.queue_navigate(req, NavDestination::SettingsVoice);
                flush_to_stdout(rt);
            }
            NotchHit::Mic => {
                rt.state.model_picker_open = false;
                toggle_mic_capture(hwnd, rt);
            }
            NotchHit::Submit => {
                rt.state.model_picker_open = false;
                submit_draft(hwnd, rt);
            }
            NotchHit::Stop => {
                voice::stop_task(rt, false);
            }
            NotchHit::Takeover => {
                if let Some(turn) = rt.state.cua_turn.clone() {
                    let req = next_req_id(rt, "takeover");
                    let _ = rt.state.queue_takeover(req, turn.turn_id);
                    flush_to_stdout(rt);
                }
            }
            NotchHit::DraftBox => {
                rt.state.model_picker_open = false;
                // 原生编辑框独立接收焦点。初始化失败时也只在用户主动点击文字区后激活备用编辑。
                if rt.input_overlay.is_none() {
                    focus::before_edit(hwnd);
                    let _ = unsafe {
                        windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow(hwnd)
                    };
                }
                activate_input = true;
            }
            NotchHit::None => {}
        }
        if rt.state.continuous_listening && !rt.state.continuous_voice_allowed() {
            stop_mic_if_any(rt, true);
        }
        ensure_anim_timer(hwnd, rt);
        present_window(hwnd, rt, activate_input);
    }

    #[test]
    fn input_focus_is_preserved_on_island_clicks() {
        let result = unsafe { wnd_proc(HWND::default(), WM_MOUSEACTIVATE, WPARAM(0), LPARAM(0)) };
        assert_eq!(result.0, MA_NOACTIVATE as isize);
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            // 灵动岛只接收点击，麦克风、停止和拖动不能抢走被控应用的键盘焦点。
            WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
            WM_ACTIVATE => {
                focus::on_activation(hwnd, wparam, lparam);
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_TIMER => {
                let timer_id = wparam.0;
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if timer_id == TIMER_ANIM_ID {
                            let now = Instant::now();
                            let dt = (now.saturating_duration_since(rt.last_tick).as_secs_f32())
                                .clamp(0.004, 0.05);
                            rt.last_tick = now;
                            // 按住时固定几何；悬停动画若改变宽度，手指下的球体会自行移走。
                            if rt.press.is_some() {
                                drain_and_render_overlay(rt, dt);
                                return LRESULT(0);
                            }
                            let (tw, th) = target_logical_size(
                                &rt.state,
                                rt.mode,
                                rt.detail,
                                rt.hovered_window,
                            );
                            let pulse = has_active_activity(&rt.state);
                            let settled = rt.motion.advance(tw, th, rt.hovered_window, pulse, dt);
                            let overlay_active = drain_and_render_overlay(rt, dt);
                            present_window(hwnd, rt, false);
                            if settled && !overlay_active {
                                stop_anim_timer(hwnd, rt);
                            }
                        } else if timer_id == TIMER_KEEPALIVE_ID {
                            if rt.always_on_top {
                                let _ = SetWindowPos(
                                    hwnd,
                                    Some(HWND_TOPMOST),
                                    0,
                                    0,
                                    0,
                                    0,
                                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                                );
                            }
                        } else if timer_id == TIMER_HOVER_CHECK_ID
                            && rt.hovered_window
                            && rt.press.is_none()
                        {
                            let mut cursor = POINT::default();
                            let mut wr = RECT::default();
                            let _ = GetCursorPos(&mut cursor);
                            let _ = GetWindowRect(hwnd, &mut wr);
                            let inside = cursor.x >= wr.left
                                && cursor.x <= wr.right
                                && cursor.y >= wr.top
                                && cursor.y <= wr.bottom;
                            if !inside {
                                rt.hovered_window = false;
                                rt.hovered_hit = NotchHit::None;
                                let _ = KillTimer(Some(hwnd), TIMER_HOVER_CHECK_ID);
                                ensure_anim_timer(hwnd, rt);
                                present_window(hwnd, rt, false);
                            }
                        }
                    }
                }
                LRESULT(0)
            }
            WM_BRIDGE_EVENT => {
                let mut should_close = false;
                let mut activate_input = false;
                let mut cancel_press = false;
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        let binding = rt.press.as_ref().map(|_| rt.state.binding.clone());
                        while let Ok(item) = rt.bridge_rx.try_recv() {
                            match item {
                                BridgeInput::Frame(host_msg) => {
                                    match rt.state.handle_host_message(*host_msg) {
                                        Ok(exit) => {
                                            if rt.state.should_collapse_after_submit {
                                                rt.state.should_collapse_after_submit = false;
                                                rt.mode = IslandMode::Compact;
                                            } else if rt.mode == IslandMode::Idle
                                                && has_active_activity(&rt.state)
                                            {
                                                rt.mode = IslandMode::Compact;
                                            } else if rt.mode == IslandMode::Compact
                                                && !has_active_activity(&rt.state)
                                                && rt.state.phase == ProgressPhase::Idle
                                            {
                                                rt.mode = IslandMode::Idle;
                                            }
                                            on_voice_update(hwnd, rt);
                                            if let Some((action, _mode)) =
                                                rt.state.pending_shortcut_action.take()
                                            {
                                                match action {
                                                    ShortcutActionKind::Summon => {
                                                        rt.mode = IslandMode::Expanded;
                                                        activate_input = true;
                                                    }
                                                    ShortcutActionKind::ToggleDictation => {
                                                        if rt.mode == IslandMode::Idle {
                                                            rt.mode = IslandMode::Compact;
                                                        }
                                                        toggle_mic_capture(hwnd, rt);
                                                    }
                                                    ShortcutActionKind::Takeover => {
                                                        if let Some(turn) =
                                                            rt.state.cua_turn.clone()
                                                        {
                                                            let req = next_req_id(rt, "takeover");
                                                            let _ = rt
                                                                .state
                                                                .queue_takeover(req, turn.turn_id);
                                                        }
                                                    }
                                                }
                                            }
                                            if let Some((bx, by)) =
                                                rt.state.pending_bounds_update.take()
                                            {
                                                cancel_press |= rt.press.is_some();
                                                rt.placement = NotchPlacement::Floating;
                                                rt.pos = (bx, by);
                                            }
                                            flush_to_stdout(rt);
                                            if exit {
                                                should_close = true;
                                                break;
                                            }
                                        }
                                        Err(code) => {
                                            let _ =
                                                rt.stdout_tx.send(AssistantToHostMessage::Error {
                                                    request_id: None,
                                                    code,
                                                    message: "Rejected host frame".into(),
                                                });
                                        }
                                    }
                                }
                                BridgeInput::Invalid { code, message } => {
                                    let _ = rt.stdout_tx.send(AssistantToHostMessage::Error {
                                        request_id: None,
                                        code,
                                        message,
                                    });
                                }
                                BridgeInput::Eof => {
                                    stop_mic_if_any(rt, false);
                                    rt.state.on_disconnect();
                                    should_close = true;
                                    break;
                                }
                            }
                        }
                        // 显示器变化或重新绑定后不能再把旧拖动的位置写入新绑定。
                        cancel_press |= binding
                            .is_some_and(|old| !rt.state.binding_active || old != rt.state.binding);
                        if !should_close {
                            let _ = drain_and_render_overlay(rt, 1.0 / 60.0);
                            ensure_anim_timer(hwnd, rt);
                            present_window(hwnd, rt, activate_input);
                        }
                    }
                }
                if cancel_press {
                    drag::end(hwnd, None);
                }
                if should_close {
                    let _ = DestroyWindow(hwnd);
                }
                LRESULT(0)
            }
            WM_AUDIO_EVENT => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        let mut drained = Vec::new();
                        if let Some(mic) = &rt.mic {
                            while let Ok(ev) = mic.receiver.try_recv() {
                                drained.push(ev);
                            }
                        }
                        for ev in drained {
                            handle_audio(rt, ev);
                        }
                        ensure_anim_timer(hwnd, rt);
                        flush_to_stdout(rt);
                        present_window(hwnd, rt, false);
                    }
                }
                LRESULT(0)
            }
            WM_INPUT_CHANGED => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if let Some(overlay) = &rt.input_overlay {
                            let text = overlay.read_text();
                            rt.state.set_draft(text);
                            rt.last_synced_draft_ver = rt.state.draft_version;
                        }
                    }
                }
                LRESULT(0)
            }
            WM_INPUT_SUBMIT => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        submit_draft(hwnd, rt);
                        present_window(hwnd, rt, false);
                    }
                }
                LRESULT(0)
            }
            WM_INPUT_ESCAPE => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.active_attempt_id.is_some() {
                            stop_mic_if_any(rt, true);
                        } else {
                            rt.mode = collapse_target(&rt.state);
                        }
                        ensure_anim_timer(hwnd, rt);
                        present_window(hwnd, rt, false);
                    }
                }
                LRESULT(0)
            }
            WM_SETCURSOR => {
                let cursor_id = if let Ok(guard) = runtime_slot().lock() {
                    match guard.as_ref().map(|rt| rt.hovered_hit) {
                        Some(NotchHit::DraftBox) => IDC_IBEAM,
                        Some(NotchHit::None) | Some(NotchHit::DragBar) | None => IDC_ARROW,
                        _ => IDC_HAND,
                    }
                } else {
                    IDC_ARROW
                };
                if let Ok(cur) = LoadCursorW(None, cursor_id) {
                    let _ = SetCursor(Some(cur));
                }
                LRESULT(1)
            }
            WM_LBUTTONDOWN => {
                let (x, y) = drag::client_point(lparam);
                let Ok(mut guard) = runtime_slot().lock() else {
                    return LRESULT(0);
                };
                let Some(rt) = guard.as_mut() else {
                    return LRESULT(0);
                };
                let hit = rt
                    .last_frame
                    .as_ref()
                    .map_or(NotchHit::None, |f| f.hit_test(x as f32, y as f32));
                let start = (rt.pos.0 + x, rt.pos.1 + y);
                rt.press = drag::Press::start(hit, start, rt.pos, rt.scale);
                if rt.press.is_some() {
                    drop(guard);
                    drag::capture(hwnd);
                } else {
                    handle_click(hwnd, rt, hit);
                }
                LRESULT(0)
            }
            WM_MOUSEMOVE => {
                let (lx, ly) = drag::client_point(lparam);
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.press.is_some() {
                            const MK_LBUTTON: usize = 1;
                            if wparam.0 & MK_LBUTTON == 0 {
                                drop(guard);
                                drag::end(hwnd, None);
                                return LRESULT(0);
                            }
                            drag::follow(hwnd, rt, (rt.pos.0 + lx, rt.pos.1 + ly));
                        } else {
                            let prev_win = rt.hovered_window;
                            let prev_hit = rt.hovered_hit;
                            rt.hovered_window = true;
                            rt.hovered_hit = rt
                                .last_frame
                                .as_ref()
                                .map_or(NotchHit::None, |f| f.hit_test(lx as f32, ly as f32));
                            if !prev_win {
                                let _ = SetTimer(Some(hwnd), TIMER_HOVER_CHECK_ID, 120, None);
                            }
                            if !prev_win || prev_hit != rt.hovered_hit {
                                ensure_anim_timer(hwnd, rt);
                                present_window(hwnd, rt, false);
                            }
                        }
                    }
                }
                LRESULT(0)
            }
            WM_MOUSEWHEEL => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.mode == IslandMode::Expanded {
                            let delta = ((wparam.0 >> 16) & 0xFFFF) as i16;
                            if rt.state.model_picker_open {
                                rt.state.scroll_model_picker(if delta > 0 { -1 } else { 1 });
                                present_window(hwnd, rt, false);
                            } else if rt.state.effective_reply_text().is_some() {
                                let (total, visible) = reply_scroll_bounds(&rt.state);
                                if total > visible {
                                    rt.state.scroll_reply(
                                        if delta > 0 { -2 } else { 2 },
                                        total,
                                        visible,
                                    );
                                    present_window(hwnd, rt, false);
                                }
                            }
                        }
                    }
                }
                LRESULT(0)
            }
            WM_LBUTTONUP => {
                drag::end(hwnd, Some(drag::client_point(lparam)));
                LRESULT(0)
            }
            WM_CANCELMODE | WM_CAPTURECHANGED => {
                drag::end(hwnd, None);
                LRESULT(0)
            }
            WM_CHAR => {
                if let Some(ch) = char::from_u32(wparam.0 as u32) {
                    if !ch.is_control() {
                        if let Ok(mut guard) = runtime_slot().lock() {
                            if let Some(rt) = guard.as_mut() {
                                if rt.mode == IslandMode::Expanded && rt.input_overlay.is_none() {
                                    rt.state.append_draft_char(ch);
                                    present_window(hwnd, rt, false);
                                }
                            }
                        }
                    }
                }
                LRESULT(0)
            }
            WM_KEYDOWN => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        match wparam.0 {
                            VK_BACK
                                if rt.mode == IslandMode::Expanded
                                    && rt.input_overlay.is_none() =>
                            {
                                rt.state.pop_draft_char();
                                present_window(hwnd, rt, false);
                            }
                            VK_RETURN if rt.mode == IslandMode::Expanded => {
                                submit_draft(hwnd, rt);
                                present_window(hwnd, rt, false);
                            }
                            VK_ESCAPE => {
                                if rt.state.model_picker_open {
                                    rt.state.model_picker_open = false;
                                } else if rt.active_attempt_id.is_some() {
                                    stop_mic_if_any(rt, true);
                                } else if rt.mode == IslandMode::Expanded {
                                    rt.mode = collapse_target(&rt.state);
                                }
                                ensure_anim_timer(hwnd, rt);
                                present_window(hwnd, rt, false);
                            }
                            _ => {}
                        }
                    }
                }
                LRESULT(0)
            }
            WM_DESTROY => {
                focus::discard(hwnd);
                drag::end(hwnd, None);
                let _ = KillTimer(Some(hwnd), TIMER_ANIM_ID);
                let _ = KillTimer(Some(hwnd), TIMER_KEEPALIVE_ID);
                let _ = KillTimer(Some(hwnd), TIMER_HOVER_CHECK_ID);
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(mut rt) = guard.take() {
                        stop_mic_if_any(&mut rt, false);
                        if let Some(mut overlay) = rt.input_overlay.take() {
                            overlay.destroy();
                        }
                    }
                }
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn run(config: WindowLaunchConfig) -> io::Result<ExitCode> {
        let (bridge_tx, bridge_rx) = mpsc::channel::<BridgeInput>();
        let (stdout_tx, stdout_rx) = mpsc::channel::<AssistantToHostMessage>();

        let state = MinimalShellState::new();
        let hello = state.build_hello(std::process::id(), config.nonce);
        let _ = stdout_tx.send(hello);

        let writer_thread = std::thread::Builder::new()
            .name("lcode-dive-stdout".into())
            .spawn(move || {
                let stdout = io::stdout();
                let mut lock = stdout.lock();
                while let Ok(msg) = stdout_rx.recv() {
                    if let Ok(line) = serde_json::to_string(&msg) {
                        if lock.write_all(line.as_bytes()).is_err()
                            || lock.write_all(b"\n").is_err()
                            || lock.flush().is_err()
                        {
                            break;
                        }
                    }
                }
            })?;

        let scale = detect_dpi_scale();
        let initial_mode = IslandMode::Idle;
        let motion = IslandMotion::new(IDLE_W, IDLE_H);
        let initial_pos = if let Some((x, y)) = config.initial_pos {
            let area = work_area_for_point(
                x + (IDLE_W * scale / 2.) as i32,
                y + (IDLE_H * scale / 2.) as i32,
            );
            clamp_origin(
                area,
                x,
                y,
                ((IDLE_W + 36.) * scale) as i32,
                ((IDLE_H + 36.) * scale) as i32,
                (18.0 * scale) as i32,
            )
        } else {
            let area = work_area();
            anchored_origin(
                area,
                ((IDLE_W + 36.0) * scale) as i32,
                ((IDLE_H + 36.0) * scale) as i32,
                (18.0 * scale) as i32,
                config.placement,
                scale,
            )
        };
        let initial_placement = if config.initial_pos.is_some() {
            NotchPlacement::Floating
        } else {
            config.placement
        };

        let hwnd = unsafe {
            let hinstance = GetModuleHandleW(None)
                .map_err(|e| io::Error::other(format!("GetModuleHandleW failed: {e}")))?;
            let class_name = w!("LCodeDiveDynamicNotchClass");
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinstance.into(),
                hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                lpszClassName: class_name,
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);
            let ex_style = WS_EX_LAYERED
                | WS_EX_NOACTIVATE
                | WS_EX_TOOLWINDOW
                | if config.always_on_top {
                    WS_EX_TOPMOST
                } else {
                    windows::Win32::UI::WindowsAndMessaging::WINDOW_EX_STYLE(0)
                };
            let hwnd = CreateWindowExW(
                ex_style,
                class_name,
                w!("LCode Dive"),
                WS_POPUP,
                initial_pos.0,
                initial_pos.1,
                ((IDLE_W + 36.0) * scale) as i32,
                ((IDLE_H + 36.0) * scale) as i32,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
            .map_err(|e| io::Error::other(format!("CreateWindowExW failed: {e}")))?;
            let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetTimer(Some(hwnd), TIMER_KEEPALIVE_ID, 1500, None);
            hwnd
        };

        let input_overlay = NativeInputOverlay::create(
            hwnd,
            (14.0 * scale).round() as i32,
            (28, 31, 39),
            (244, 246, 250),
        );
        let screen_overlay = Win32ScreenOverlay::create();

        {
            let mut guard = runtime_slot()
                .lock()
                .map_err(|_| io::Error::other("runtime lock poisoned"))?;
            *guard = Some(WindowRuntime {
                state,
                mode: initial_mode,
                motion,
                last_tick: Instant::now(),
                anim_running: false,
                hovered_window: false,
                hovered_hit: NotchHit::None,
                scale,
                placement: initial_placement,
                always_on_top: config.always_on_top,
                detail: config.detail,
                waveform_bars: [0.0; 12],
                last_frame: None,
                input_overlay,
                overlay_state: OverlayState::new(),
                screen_overlay,
                start_instant: Instant::now(),
                last_synced_draft_ver: 0,
                mic: None,
                vad: SpeechEndpointDetector::new(),
                conversation: Default::default(),
                approval_at_onset: None,
                pending_approval_by_sentence: Default::default(),
                active_attempt_id: None,
                req_counter: 0,
                press: None,
                pos: initial_pos,
                bridge_rx,
                stdout_tx,
            });
        }

        if let Ok(mut guard) = runtime_slot().lock() {
            if let Some(rt) = guard.as_mut() {
                ensure_anim_timer(hwnd, rt);
                present_window(hwnd, rt, false);
            }
        }

        let raw_hwnd = hwnd.0 as isize;
        let _reader_thread = std::thread::Builder::new()
            .name("lcode-dive-stdin".into())
            .spawn(move || {
                let stdin = io::stdin();
                let mut reader = stdin.lock();
                let mut buf = Vec::with_capacity(4096);
                loop {
                    buf.clear();
                    let mut oversized = false;
                    let read_result = (|| -> io::Result<bool> {
                        loop {
                            let avail = reader.fill_buf()?;
                            if avail.is_empty() {
                                return Ok(!buf.is_empty() || oversized);
                            }
                            if let Some(pos) = avail.iter().position(|&b| b == b'\n') {
                                if !oversized && buf.len() + pos <= MAX_CONTROL_FRAME_BYTES + 1 {
                                    buf.extend_from_slice(&avail[..pos]);
                                } else {
                                    oversized = true;
                                }
                                reader.consume(pos + 1);
                                return Ok(true);
                            }
                            let len = avail.len();
                            if !oversized && buf.len() + len <= MAX_CONTROL_FRAME_BYTES + 1 {
                                buf.extend_from_slice(avail);
                            } else {
                                oversized = true;
                                buf.clear();
                            }
                            reader.consume(len);
                        }
                    })();
                    let Ok(has_line) = read_result else {
                        let _ = bridge_tx.send(BridgeInput::Eof);
                        unsafe {
                            let _ = PostMessageW(
                                Some(HWND(raw_hwnd as *mut _)),
                                WM_BRIDGE_EVENT,
                                WPARAM(0),
                                LPARAM(0),
                            );
                        }
                        break;
                    };
                    if !has_line {
                        let _ = bridge_tx.send(BridgeInput::Eof);
                        unsafe {
                            let _ = PostMessageW(
                                Some(HWND(raw_hwnd as *mut _)),
                                WM_BRIDGE_EVENT,
                                WPARAM(0),
                                LPARAM(0),
                            );
                        }
                        break;
                    }
                    if oversized {
                        let _ = bridge_tx.send(BridgeInput::Invalid {
                            code: BridgeErrorCode::FrameTooLarge,
                            message: "Host frame exceeded 64 KiB limit".into(),
                        });
                    } else {
                        if buf.last() == Some(&b'\r') {
                            buf.pop();
                        }
                        if let Ok(line) = std::str::from_utf8(&buf) {
                            if !line.is_empty() {
                                match parse_host_to_assistant_line(line) {
                                    Ok(frame) => {
                                        let _ = bridge_tx.send(BridgeInput::Frame(Box::new(frame)));
                                    }
                                    Err(err) => {
                                        let _ = bridge_tx.send(BridgeInput::Invalid {
                                            code: err.code,
                                            message: err.message,
                                        });
                                    }
                                }
                            }
                        } else {
                            let _ = bridge_tx.send(BridgeInput::Invalid {
                                code: BridgeErrorCode::InvalidFrame,
                                message: "Host frame is not valid UTF-8".into(),
                            });
                        }
                    }
                    unsafe {
                        let _ = PostMessageW(
                            Some(HWND(raw_hwnd as *mut _)),
                            WM_BRIDGE_EVENT,
                            WPARAM(0),
                            LPARAM(0),
                        );
                    }
                }
            })?;

        unsafe {
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        drop(writer_thread);
        Ok(ExitCode::SUCCESS)
    }
}
