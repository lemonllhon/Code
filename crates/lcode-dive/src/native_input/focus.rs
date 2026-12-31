//! 仅归还当前编辑器临时取得的前台窗口。目标定位和执行仍由 Host 核实。
use std::cell::Cell;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{WA_CLICKACTIVE, WA_INACTIVE};

#[derive(Clone, Copy)]
pub(super) struct WindowInfo {
    pub(super) pid: u32,
    pub(super) tid: u32,
    pub(super) visible: bool,
    pub(super) minimized: bool,
}

fn external_owner(hwnd: HWND) -> Option<(u32, u32)> {
    let info = desktop::window_info(hwnd)?;
    (info.pid != 0
        && info.pid != std::process::id()
        && info.tid != 0
        && info.visible
        && !info.minimized)
        .then_some((info.pid, info.tid))
}

#[derive(Clone, Copy)]
struct EditFocus {
    editor: HWND,
    previous: HWND,
    owner: (u32, u32),
}

// 切换前台会同步回调 WM_ACTIVATE，不能再次获取窗口运行时的 Mutex。
thread_local! {
    static EDIT_FOCUS: Cell<Option<EditFocus>> = const { Cell::new(None) };
}

fn remember(editor: HWND, previous: HWND) {
    EDIT_FOCUS.set(external_owner(previous).map(|owner| EditFocus {
        editor,
        previous,
        owner,
    }));
}

pub(crate) fn before_edit(editor: HWND) {
    let previous = desktop::foreground();
    if previous != editor {
        remember(editor, previous);
    }
}

pub(crate) fn on_activation(editor: HWND, wparam: WPARAM, lparam: LPARAM) {
    match wparam.0 as u32 & 0xffff {
        WA_INACTIVE => discard(editor),
        // 跨线程切换时旧窗口参数可能为空。仅实际点击激活可补记，普通激活不猜测来源。
        WA_CLICKACTIVE
            if lparam.0 != 0 && EDIT_FOCUS.get().is_none() && desktop::foreground() == editor =>
        {
            remember(editor, HWND(lparam.0 as *mut _));
        }
        _ => {}
    }
}

pub(crate) fn discard(editor: HWND) {
    if EDIT_FOCUS.get().is_some_and(|focus| focus.editor == editor) {
        EDIT_FOCUS.set(None);
    }
}

pub(crate) fn release() {
    // 先消费再调用系统。失焦、句柄复用或系统拒绝时均不重试，也不猜测其他后台窗口。
    let Some(focus) = EDIT_FOCUS.take() else {
        return;
    };
    if external_owner(focus.previous) == Some(focus.owner) && desktop::foreground() == focus.editor
    {
        desktop::restore(focus.previous);
    }
}

#[cfg(test)]
use super::focus_tests as desktop;

#[cfg(not(test))]
mod desktop {
    use super::{WindowInfo, HWND};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
        SetForegroundWindow,
    };

    pub(super) fn foreground() -> HWND {
        unsafe { GetForegroundWindow() }
    }

    pub(super) fn window_info(hwnd: HWND) -> Option<WindowInfo> {
        unsafe {
            if hwnd.is_invalid() || !IsWindow(Some(hwnd)).as_bool() {
                return None;
            }
            let mut pid = 0;
            let tid = GetWindowThreadProcessId(hwnd, Some(&mut pid));
            Some(WindowInfo {
                pid,
                tid,
                visible: IsWindowVisible(hwnd).as_bool(),
                minimized: IsIconic(hwnd).as_bool(),
            })
        }
    }

    pub(super) fn restore(hwnd: HWND) {
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }
    }
}
