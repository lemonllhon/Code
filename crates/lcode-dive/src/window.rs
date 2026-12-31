//! Native floating Dynamic Notch window runtime for LCode Dive.
//!
//! Win32 layered window presentation adapted from BUADive (commit ab3cfb13, MIT license):
//! `crates/buadive-app/src/notch/windows.rs`.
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
pub fn run_native_window_bridge(config: WindowLaunchConfig) -> std::io::Result<std::process::ExitCode> {
    win_impl::run(config)
}

#[cfg(not(windows))]
pub fn run_native_window_bridge(_config: WindowLaunchConfig) -> std::io::Result<std::process::ExitCode> {
    // macOS/Linux native window backends arrive in P3; headless --bridge-stdio works cross-platform today.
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

    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW,
        GetMonitorInfoW, MonitorFromPoint, SelectObject, SetBkMode, SetTextColor, AC_SRC_ALPHA,
        AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CLEARTYPE_QUALITY,
        CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_CENTER,
        DT_END_ELLIPSIS, DT_LEFT, DT_SINGLELINE, DT_VCENTER, FF_SWISS, FW_NORMAL, FW_SEMIBOLD,
        MONITORINFO, MONITOR_DEFAULTTONEAREST, OUT_DEFAULT_PRECIS, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos,
        GetMessageW, GetWindowRect, LoadCursorW, PostMessageW, PostQuitMessage, RegisterClassW,
        SetWindowDisplayAffinity, SetWindowPos, ShowWindow, SystemParametersInfoW,
        TranslateMessage, UpdateLayeredWindow, CS_HREDRAW, CS_VREDRAW, HWND_NOTOPMOST,
        HWND_TOPMOST, IDC_ARROW, MSG, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW,
        SW_SHOWNOACTIVATE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, ULW_ALPHA,
        WDA_EXCLUDEFROMCAPTURE, WM_APP, WM_CHAR, WM_DESTROY, WM_KEYDOWN, WM_LBUTTONDOWN,
        WM_LBUTTONUP, WM_MOUSEMOVE, WNDCLASSW, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        WS_POPUP,
    };

    use super::WindowLaunchConfig;
    use crate::audio::{start_default_mic_capture, CaptureEvent, MicCaptureHandle};
    use crate::notch_ui::{render_notch, NotchDetail, NotchFrame, NotchHit, NotchPlacement};
    use crate::protocol::{
        parse_host_to_assistant_line, AssistantMode, AssistantToHostMessage, BridgeErrorCode,
        HostToAssistantMessage, NavDestination, ShortcutActionKind, TargetPreviewMode, TargetScope,
        TargetWindowHandle, MAX_CONTROL_FRAME_BYTES,
    };
    use crate::state::MinimalShellState;

    const WM_BRIDGE_EVENT: u32 = WM_APP + 1;
    const WM_AUDIO_EVENT: u32 = WM_APP + 2;
    const VK_BACK: usize = 0x08;
    const VK_RETURN: usize = 0x0D;
    const VK_ESCAPE: usize = 0x1B;

    enum BridgeInput {
        Frame(Box<HostToAssistantMessage>),
        Invalid { code: BridgeErrorCode, message: String },
        Eof,
    }

    struct WindowRuntime {
        state: MinimalShellState,
        expanded: bool,
        placement: NotchPlacement,
        always_on_top: bool,
        detail: NotchDetail,
        waveform_bars: [f32; 12],
        last_frame: Option<NotchFrame>,
        mic: Option<MicCaptureHandle>,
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

    fn anchored_origin(area: RECT, w: i32, h: i32, placement: NotchPlacement) -> (i32, i32) {
        let cx = area.left + ((area.right - area.left) - w) / 2;
        match placement {
            NotchPlacement::Top => (cx, area.top + 12),
            NotchPlacement::Bottom => (cx, area.bottom - h - 16),
            NotchPlacement::Floating => (cx, area.top + 96),
        }
    }

    fn clamp_origin(area: RECT, x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
        let max_x = (area.right - w).max(area.left);
        let max_y = (area.bottom - h).max(area.top);
        (x.clamp(area.left, max_x), y.clamp(area.top, max_y))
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

    fn present_window(hwnd: HWND, rt: &mut WindowRuntime) {
        let frame = render_notch(&rt.state, rt.expanded, rt.detail, &rt.waveform_bars);
        let w = frame.width;
        let h = frame.height;
        let (x, y) = if rt.placement == NotchPlacement::Floating {
            let area = work_area_for_point(rt.pos.0 + w / 2, rt.pos.1 + h / 2);
            clamp_origin(area, rt.pos.0, rt.pos.1, w, h)
        } else {
            let area = work_area();
            anchored_origin(area, w, h, rt.placement)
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
                // tiny-skia is premultiplied RGBA; Win32 UpdateLayeredWindow expects premultiplied BGRA.
                for i in 0..pixel_count {
                    dst[i * 4] = src[i * 4 + 2];
                    dst[i * 4 + 1] = src[i * 4 + 1];
                    dst[i * 4 + 2] = src[i * 4];
                    dst[i * 4 + 3] = src[i * 4 + 3];
                }
            }

            // Render crisp native CJK/Latin text via GDI over the anti-aliased tiny-skia background.
            let _ = SetBkMode(hdc_mem, TRANSPARENT);
            for run in &frame.texts {
                let weight = if run.bold { FW_SEMIBOLD.0 as i32 } else { FW_NORMAL.0 as i32 };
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
                let _ = SetTextColor(hdc_mem, COLORREF((r as u32) | ((g as u32) << 8) | ((b as u32) << 16)));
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

            // Restore opaque alpha on painted text pixels where GDI cleared the alpha byte.
            if !bits.is_null() {
                let pixel_count = (w * h) as usize;
                let dst = std::slice::from_raw_parts_mut(bits.cast::<u8>(), pixel_count * 4);
                let src = frame.pixmap.data();
                for i in 0..pixel_count {
                    let orig_a = src[i * 4 + 3];
                    if orig_a > 0 && dst[i * 4 + 3] == 0 {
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
            let _ = SetWindowPos(hwnd, Some(z_order), x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            SelectObject(hdc_mem, old_bm);
            let _ = DeleteObject(hbm.into());
            let _ = DeleteDC(hdc_mem);
        }
        rt.last_frame = Some(frame);
    }

    fn toggle_mic_capture(hwnd: HWND, rt: &mut WindowRuntime) {
        if let Some(attempt_id) = rt.active_attempt_id.clone() {
            if let Some(mic) = rt.mic.take() {
                mic.stop();
            }
            let req = next_req_id(rt, "dict-finish");
            let _ = rt.state.queue_dictation_finish(req, attempt_id);
            rt.active_attempt_id = None;
            rt.waveform_bars = [0.0; 12];
            flush_to_stdout(rt);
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
            if rt.state.queue_dictation_start(req, attempt_id.clone()).is_ok() {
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
    }

    fn request_target_preview(
        rt: &mut WindowRuntime,
        mode: TargetPreviewMode,
        cycle_next: bool,
    ) {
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
        match hit {
            NotchHit::ToggleExpand => {
                if rt.expanded && rt.active_attempt_id.is_some() {
                    // 收起小窗取消未定稿录音，但保留绑定与可达接管入口（开发方案 §5.1）。
                    stop_mic_if_any(rt, true);
                }
                rt.expanded = !rt.expanded;
            }
            NotchHit::ModeAsk => {
                rt.state.set_mode(AssistantMode::Ask);
            }
            NotchHit::ModeLook => {
                if rt.state.mode_allowed(AssistantMode::Look) {
                    rt.state.set_mode(AssistantMode::Look);
                    request_target_preview(rt, TargetPreviewMode::Look, false);
                }
            }
            NotchHit::ModeAct => {
                if rt.state.mode_allowed(AssistantMode::Act) {
                    rt.state.set_mode(AssistantMode::Act);
                    request_target_preview(rt, TargetPreviewMode::Act, false);
                }
            }
            NotchHit::PreviewTarget => match rt.state.selected_mode {
                AssistantMode::Look => request_target_preview(rt, TargetPreviewMode::Look, true),
                AssistantMode::Act => request_target_preview(rt, TargetPreviewMode::Act, true),
                AssistantMode::Ask => {}
            },
            NotchHit::ConfirmTarget => {
                let _ = rt.state.confirm_selected_target();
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
                let req = next_req_id(rt, "submit");
                if rt.state.queue_submit(req).is_ok() {
                    rt.state.set_draft("");
                    flush_to_stdout(rt);
                }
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
            NotchHit::DraftBox | NotchHit::None => {}
        }
        present_window(hwnd, rt);
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_BRIDGE_EVENT => {
                let mut should_close = false;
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
                                            if let Some((action, _mode)) =
                                                rt.state.pending_shortcut_action.take()
                                            {
                                                match action {
                                                    ShortcutActionKind::Summon => {
                                                        rt.expanded = true;
                                                    }
                                                    ShortcutActionKind::ToggleDictation => {
                                                        rt.expanded = true;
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
                                            let _ = rt.stdout_tx.send(AssistantToHostMessage::Error {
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
                            present_window(hwnd, rt);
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
                        present_window(hwnd, rt);
                    }
                }
                LRESULT(0)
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
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(rt) = guard.as_mut() {
                        if rt.dragging {
                            let mut cursor = POINT::default();
                            let _ = GetCursorPos(&mut cursor);
                            let w = rt.last_frame.as_ref().map_or(468, |f| f.width);
                            let h = rt.last_frame.as_ref().map_or(168, |f| f.height);
                            let area = work_area_for_point(cursor.x, cursor.y);
                            let (nx, ny) = clamp_origin(
                                area,
                                cursor.x - rt.drag_offset.0,
                                cursor.y - rt.drag_offset.1,
                                w,
                                h,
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
                            let w = rt.last_frame.as_ref().map_or(468, |f| f.width).max(160) as u32;
                            let h = rt.last_frame.as_ref().map_or(168, |f| f.height).max(32) as u32;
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
                                if rt.expanded {
                                    rt.state.append_draft_char(ch);
                                    present_window(hwnd, rt);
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
                            VK_BACK if rt.expanded => {
                                rt.state.pop_draft_char();
                                present_window(hwnd, rt);
                            }
                            VK_RETURN if rt.expanded => {
                                let req = next_req_id(rt, "submit");
                                if rt.state.queue_submit(req).is_ok() {
                                    rt.state.set_draft("");
                                    flush_to_stdout(rt);
                                    present_window(hwnd, rt);
                                }
                            }
                            VK_ESCAPE => {
                                if rt.active_attempt_id.is_some() {
                                    stop_mic_if_any(rt, true);
                                } else if rt.expanded {
                                    rt.expanded = false;
                                }
                                present_window(hwnd, rt);
                            }
                            _ => {}
                        }
                    }
                }
                LRESULT(0)
            }
            WM_DESTROY => {
                if let Ok(mut guard) = runtime_slot().lock() {
                    if let Some(mut rt) = guard.take() {
                        stop_mic_if_any(&mut rt, false);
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

        let initial_pos = if let Some((x, y)) = config.initial_pos {
            let area = work_area_for_point(x + 234, y + 84);
            clamp_origin(area, x, y, 468, 168)
        } else {
            let area = work_area();
            anchored_origin(area, 468, 168, config.placement)
        };
        let initial_placement = if config.initial_pos.is_some() {
            NotchPlacement::Floating
        } else {
            config.placement
        };
        {
            let mut guard = runtime_slot()
                .lock()
                .map_err(|_| io::Error::other("runtime lock poisoned"))?;
            *guard = Some(WindowRuntime {
                state,
                expanded: true,
                placement: initial_placement,
                always_on_top: config.always_on_top,
                detail: config.detail,
                waveform_bars: [0.0; 12],
                last_frame: None,
                mic: None,
                active_attempt_id: None,
                req_counter: 0,
                dragging: false,
                drag_offset: (0, 0),
                pos: initial_pos,
                bridge_rx,
                stdout_tx,
            });
        }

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
                468,
                168,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
            .map_err(|e| io::Error::other(format!("CreateWindowExW failed: {e}")))?;
            let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            hwnd
        };

        if let Ok(mut guard) = runtime_slot().lock() {
            if let Some(rt) = guard.as_mut() {
                present_window(hwnd, rt);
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
