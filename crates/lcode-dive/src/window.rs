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
    use std::io::{self, BufRead, Write};
    use std::process::ExitCode;
    use std::sync::{mpsc, Mutex, OnceLock};
    use std::time::Instant;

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
        HWND_NOTOPMOST, HWND_TOPMOST, IDC_ARROW, IDC_HAND, IDC_IBEAM, MSG, SPI_GETWORKAREA,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, ULW_ALPHA, WDA_EXCLUDEFROMCAPTURE, WM_APP, WM_CHAR,
        WM_DESTROY, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_SETCURSOR, WM_TIMER,
        WNDCLASSW, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    use super::WindowLaunchConfig;
    use crate::audio::{
        start_default_mic_capture, CaptureEvent, MicCaptureHandle, SpeechEndpointDetector,
        VadDecision,
    };
    use crate::native_input::{
        NativeInputOverlay, WM_INPUT_CHANGED, WM_INPUT_ESCAPE, WM_INPUT_SUBMIT,
    };
    use crate::notch_ui::{
        render_island, target_logical_size, IslandMode, IslandMotion, NotchDetail, NotchFrame,
        NotchHit, NotchPlacement, IDLE_H, IDLE_W,
    };
    use crate::overlay::win_overlay::Win32ScreenOverlay;
    use crate::overlay::OverlayState;
    use crate::protocol::{
        parse_host_to_assistant_line, ApprovalDecision, AssistantMode, AssistantToHostMessage,
        BridgeErrorCode, HostToAssistantMessage, NavDestination, ProgressPhase, ShortcutActionKind,
        TargetPreviewMode, TargetScope, TargetWindowHandle, MAX_CONTROL_FRAME_BYTES,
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
        active_attempt_id: Option<String>,
        req_counter: u64,
        dragging: bool,
        drag_offset: (i32, i32),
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
            let _ = rt.stdout_tx.send(msg);
        }
    }

    fn has_active_activity(state: &MinimalShellState) -> bool {
        state.active_dictation.is_some()
            || state.cua_turn.is_some()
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

    fn stop_mic_if_any(rt: &mut WindowRuntime, cancel_host: bool) {
        if let Some(mic) = rt.mic.take() {
            mic.stop();
        }
        if let Some(attempt_id) = rt.active_attempt_id.take() {
            if cancel_host {
                let req = next_req_id(rt, "dict-cancel");
                let _ = rt.state.queue_dictation_cancel(req, attempt_id);
                flush_to_stdout(rt);
            }
        }
        rt.waveform_bars = [0.0; 12];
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
        let Some(overlay) = rt.input_overlay.as_mut() else {
            return;
        };
        if rt.last_synced_draft_ver != rt.state.draft_version {
            overlay.set_text(&rt.state.draft_text);
            rt.last_synced_draft_ver = rt.state.draft_version;
        }
        let (target_w, target_h) =
            target_logical_size(&rt.state, rt.mode, rt.detail, rt.hovered_window);
        let settled_open = rt.mode == IslandMode::Expanded
            && (rt.motion.width.value - target_w).abs() < 18.0
            && (rt.motion.height.value - target_h).abs() < 16.0;

        if settled_open {
            if let Some(ir) = frame.input_rect {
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
        }
        overlay.sync_bounds(0, 0, 0, 0, false, rt.always_on_top, false);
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
        let (x, y) = if rt.placement == NotchPlacement::Floating {
            let area = work_area_for_point(rt.pos.0 + w / 2, rt.pos.1 + h / 2);
            clamp_origin(area, rt.pos.0, rt.pos.1, w, h, pad)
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

    fn finish_mic_capture(rt: &mut WindowRuntime) {
        if let Some(attempt_id) = rt.active_attempt_id.take() {
            if let Some(mic) = rt.mic.take() {
                mic.stop();
            }
            let req = next_req_id(rt, "dict-finish");
            let _ = rt.state.queue_dictation_finish(req, attempt_id);
            rt.waveform_bars = [0.0; 12];
            rt.vad.reset();
            flush_to_stdout(rt);
        }
    }

    fn toggle_mic_capture(hwnd: HWND, rt: &mut WindowRuntime) {
        if rt.active_attempt_id.is_some() {
            finish_mic_capture(rt);
        } else {
            let voice_ready = rt
                .state
                .voice_summary
                .as_ref()
                .is_some_and(|v| v.enabled && v.available);
            if !voice_ready {
                let req = next_req_id(rt, "nav-voice");
                let _ = rt.state.queue_navigate(req, NavDestination::SettingsVoice);
                flush_to_stdout(rt);
                return;
            }
            let attempt_id = next_req_id(rt, "attempt");
            let req = next_req_id(rt, "dict-start");
            if rt
                .state
                .queue_dictation_start(req, attempt_id.clone())
                .is_ok()
            {
                rt.vad.reset();
                let raw_hwnd = hwnd.0 as isize;
                match start_default_mic_capture(move || unsafe {
                    let _ = PostMessageW(
                        Some(HWND(raw_hwnd as *mut _)),
                        WM_AUDIO_EVENT,
                        WPARAM(0),
                        LPARAM(0),
                    );
                }) {
                    Ok(handle) => {
                        rt.active_attempt_id = Some(attempt_id);
                        rt.mic = Some(handle);
                    }
                    Err(_) => {
                        let cancel_req = next_req_id(rt, "dict-cancel");
                        let _ = rt.state.queue_dictation_cancel(cancel_req, attempt_id);
                        rt.state.last_dictation_error = Some(if rt.state.is_zh() {
                            "麦克风不可用或未授权".into()
                        } else {
                            "Microphone unavailable or denied".into()
                        });
                    }
                }
                flush_to_stdout(rt);
            }
        }
        ensure_anim_timer(hwnd, rt);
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

    fn handle_click(hwnd: HWND, rt: &mut WindowRuntime, px: f32, py: f32) {
        let hit = rt
            .last_frame
            .as_ref()
            .map_or(NotchHit::None, |f| f.hit_test(px, py));
        let mut activate_input = false;
        match hit {
            NotchHit::ToggleExpand => {
                if rt.mode == IslandMode::Expanded {
                    if rt.active_attempt_id.is_some() {
                        stop_mic_if_any(rt, true);
                    }
                    rt.mode = collapse_target(&rt.state);
                } else {
                    rt.mode = IslandMode::Expanded;
                    activate_input = true;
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
                activate_input = true;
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
            NotchHit::DragBar => {
                let mut cursor = POINT::default();
                let mut wr = RECT::default();
                unsafe {
                    let _ = GetCursorPos(&mut cursor);
                    let _ = GetWindowRect(hwnd, &mut wr);
                }
                rt.placement = NotchPlacement::Floating;
                rt.dragging = true;
                rt.drag_offset = (cursor.x - wr.left, cursor.y - wr.top);
            }
            NotchHit::OpenSession => {
                let req = next_req_id(rt, "nav-session");
                let _ = rt.state.queue_navigate(req, NavDestination::Session);
                flush_to_stdout(rt);
            }
            NotchHit::OpenVoiceSettings => {
                let req = next_req_id(rt, "nav-voice");
                let _ = rt.state.queue_navigate(req, NavDestination::SettingsVoice);
                flush_to_stdout(rt);
            }
            NotchHit::Mic => {
                toggle_mic_capture(hwnd, rt);
            }
            NotchHit::Submit => {
                submit_draft(hwnd, rt);
            }
            NotchHit::Stop => {
                if let Some(exec_id) = rt.state.active_foreground_execution_id.clone() {
                    let req = next_req_id(rt, "stop");
                    let _ = rt.state.queue_stop(req, exec_id);
                    flush_to_stdout(rt);
                }
            }
            NotchHit::Takeover => {
                if let Some(turn) = rt.state.cua_turn.clone() {
                    let req = next_req_id(rt, "takeover");
                    let _ = rt.state.queue_takeover(req, turn.turn_id);
                    flush_to_stdout(rt);
                }
            }
            NotchHit::DraftBox => {
                activate_input = true;
            }
            NotchHit::None => {}
        }
        ensure_anim_timer(hwnd, rt);
        present_window(hwnd, rt, activate_input);
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_TIMER => {
                let timer_id = wparam.0;
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if timer_id == TIMER_ANIM_ID {
                            let now = Instant::now();
                            let dt = (now.saturating_duration_since(rt.last_tick).as_secs_f32())
                                .clamp(0.004, 0.05);
                            rt.last_tick = now;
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
                            && !rt.dragging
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
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        while let Ok(item) = rt.bridge_rx.try_recv() {
                            match item {
                                BridgeInput::Frame(host_msg) => {
                                    match rt.state.handle_host_message(*host_msg) {
                                        Ok(exit) => {
                                            if rt.state.active_dictation.is_none()
                                                && rt.active_attempt_id.is_some()
                                            {
                                                stop_mic_if_any(rt, false);
                                            }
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
                                            if let Some(reflex) =
                                                rt.state.pending_voice_reflex.take()
                                            {
                                                match reflex {
                                                    LocalVoiceReflex::StopOrTakeover => {
                                                        if let Some(turn) =
                                                            rt.state.cua_turn.clone()
                                                        {
                                                            let req = next_req_id(rt, "takeover");
                                                            let _ = rt
                                                                .state
                                                                .queue_takeover(req, turn.turn_id);
                                                        } else if let Some(exec_id) = rt
                                                            .state
                                                            .active_foreground_execution_id
                                                            .clone()
                                                        {
                                                            let req = next_req_id(rt, "stop");
                                                            let _ =
                                                                rt.state.queue_stop(req, exec_id);
                                                        }
                                                    }
                                                    LocalVoiceReflex::ResolveApproval(decision) => {
                                                        let req = next_req_id(rt, "voice-approve");
                                                        let _ = rt
                                                            .state
                                                            .queue_resolve_approval(req, decision);
                                                    }
                                                }
                                            }
                                            if rt.state.pending_auto_submit {
                                                rt.state.pending_auto_submit = false;
                                                submit_draft(hwnd, rt);
                                            }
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
                        if !should_close {
                            let _ = drain_and_render_overlay(rt, 1.0 / 60.0);
                            ensure_anim_timer(hwnd, rt);
                            present_window(hwnd, rt, activate_input);
                        }
                    }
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
                            match ev {
                                CaptureEvent::Packet(pkt) => {
                                    if let Some(attempt_id) = rt.active_attempt_id.clone() {
                                        rt.waveform_bars.rotate_left(1);
                                        rt.waveform_bars[11] = pkt.rms_level;
                                        let encoded = STANDARD.encode(&pkt.pcm_s16le);
                                        if rt
                                            .state
                                            .queue_dictation_audio(attempt_id, pkt.seq, encoded)
                                            .is_err()
                                        {
                                            stop_mic_if_any(rt, true);
                                            break;
                                        }
                                        if rt.state.assistant_prefs.vad_silence_auto_stop {
                                            match rt.vad.observe(pkt.rms_level) {
                                                VadDecision::SpeechEnded => {
                                                    finish_mic_capture(rt);
                                                    break;
                                                }
                                                VadDecision::InitialSilenceTimeout => {
                                                    stop_mic_if_any(rt, true);
                                                    rt.state.last_status_notice =
                                                        Some(if rt.state.is_zh() {
                                                            "未检测到说话，已自动结束录音".into()
                                                        } else {
                                                            "No speech detected; recording stopped"
                                                                .into()
                                                        });
                                                    break;
                                                }
                                                VadDecision::Continue => {}
                                            }
                                        }
                                    }
                                }
                                CaptureEvent::LimitReached => {
                                    if let Some(attempt_id) = rt.active_attempt_id.take() {
                                        if let Some(mic) = rt.mic.take() {
                                            mic.stop();
                                        }
                                        let req = next_req_id(rt, "dict-finish");
                                        let _ = rt.state.queue_dictation_finish(req, attempt_id);
                                    }
                                }
                                CaptureEvent::Error(_) => {
                                    stop_mic_if_any(rt, true);
                                }
                            }
                        }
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
                let x = (lparam.0 & 0xFFFF) as i16 as f32;
                let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as f32;
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        handle_click(hwnd, rt, x, y);
                    }
                }
                LRESULT(0)
            }
            WM_MOUSEMOVE => {
                let lx = (lparam.0 & 0xFFFF) as i16 as f32;
                let ly = ((lparam.0 >> 16) & 0xFFFF) as i16 as f32;
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.dragging {
                            let mut cursor = POINT::default();
                            let _ = GetCursorPos(&mut cursor);
                            let w = rt.last_frame.as_ref().map_or(444, |f| f.width);
                            let h = rt.last_frame.as_ref().map_or(186, |f| f.height);
                            let pad = rt.last_frame.as_ref().map_or(18, |f| f.shadow_pad_px);
                            let area = work_area_for_point(cursor.x, cursor.y);
                            let (nx, ny) = clamp_origin(
                                area,
                                cursor.x - rt.drag_offset.0,
                                cursor.y - rt.drag_offset.1,
                                w,
                                h,
                                pad,
                            );
                            rt.pos = (nx, ny);
                            let z_order = if rt.always_on_top {
                                HWND_TOPMOST
                            } else {
                                HWND_NOTOPMOST
                            };
                            let _ = SetWindowPos(
                                hwnd,
                                Some(z_order),
                                nx,
                                ny,
                                0,
                                0,
                                SWP_NOACTIVATE | SWP_NOSIZE,
                            );
                            if let Some(frame) = rt.last_frame.clone() {
                                sync_native_input(rt, &frame, nx, ny, false);
                            }
                        } else {
                            let prev_win = rt.hovered_window;
                            let prev_hit = rt.hovered_hit;
                            rt.hovered_window = true;
                            rt.hovered_hit = rt
                                .last_frame
                                .as_ref()
                                .map_or(NotchHit::None, |f| f.hit_test(lx, ly));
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
            WM_LBUTTONUP => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.dragging {
                            rt.dragging = false;
                            let w = rt.last_frame.as_ref().map_or(444, |f| f.width).max(160) as u32;
                            let h = rt.last_frame.as_ref().map_or(186, |f| f.height).max(32) as u32;
                            if rt
                                .state
                                .queue_bounds_committed(rt.pos.0, rt.pos.1, w, h)
                                .is_ok()
                            {
                                flush_to_stdout(rt);
                            }
                        }
                    }
                }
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
                                if rt.active_attempt_id.is_some() {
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
        let initial_mode = IslandMode::Expanded;
        // 从极简 Idle 胶囊尺寸起步，让首帧通过 60fps 临界阻尼弹簧丝滑展开成输入态！
        let motion = IslandMotion::new(IDLE_W, IDLE_H);
        let initial_pos = if let Some((x, y)) = config.initial_pos {
            let area = work_area_for_point(x + 220, y + 90);
            clamp_origin(
                area,
                x,
                y,
                (444.0 * scale) as i32,
                (186.0 * scale) as i32,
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
                active_attempt_id: None,
                req_counter: 0,
                dragging: false,
                drag_offset: (0, 0),
                pos: initial_pos,
                bridge_rx,
                stdout_tx,
            });
        }

        if let Ok(mut guard) = runtime_slot().lock() {
            if let Some(rt) = guard.as_mut() {
                ensure_anim_timer(hwnd, rt);
                present_window(hwnd, rt, true);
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
