use super::*;
use focus::WindowInfo;
use windows::Win32::UI::WindowsAndMessaging::{WA_CLICKACTIVE, WA_INACTIVE, WM_MOUSEACTIVATE};

// 隔离编辑器和被控窗口，测试不向桌面切换焦点或发键。
const EDITOR: HWND = HWND(std::ptr::null_mut());
const ORIGINAL: HWND = HWND(101 as *mut _);
const FALLBACK: HWND = HWND(102 as *mut _);
const WINDOW: WindowInfo = WindowInfo {
    pid: 42,
    tid: 8,
    visible: true,
    minimized: false,
};

thread_local! {
    static FOREGROUND: Cell<HWND> = const { Cell::new(ORIGINAL) };
    static RESTORES: Cell<usize> = const { Cell::new(0) };
    static WINDOW_INFO: Cell<Option<WindowInfo>> = const { Cell::new(Some(WINDOW)) };
    static DENIED: Cell<bool> = const { Cell::new(false) };
}

pub(super) fn foreground() -> HWND {
    FOREGROUND.get()
}

pub(super) fn window_info(hwnd: HWND) -> Option<WindowInfo> {
    if hwnd == ORIGINAL {
        WINDOW_INFO.get()
    } else {
        None
    }
}

pub(super) fn restore(hwnd: HWND) {
    RESTORES.set(RESTORES.get() + 1);
    if DENIED.get() {
        return;
    }
    focus::on_activation(
        FOREGROUND.replace(hwnd),
        WPARAM(WA_INACTIVE as usize),
        LPARAM(0),
    );
}

pub(crate) fn click_edit() {
    FOREGROUND.set(ORIGINAL);
    RESTORES.set(0);
    WINDOW_INFO.set(Some(WINDOW));
    unsafe {
        container_proc(EDITOR, WM_MOUSEACTIVATE, WPARAM(0), LPARAM(0));
    }
    FOREGROUND.set(EDITOR);
    focus::on_activation(EDITOR, WPARAM(WA_CLICKACTIVE as usize), LPARAM(0));
}

pub(crate) fn assert_editing() {
    assert_eq!(FOREGROUND.get(), EDITOR);
    assert_eq!(RESTORES.get(), 0);
}

pub(crate) fn assert_returned_once() {
    assert_eq!(FOREGROUND.get(), ORIGINAL);
    assert_eq!(RESTORES.get(), 1);
}

#[test]
fn losing_editor_foreground_or_owner_identity_never_steals_or_retries() {
    for changed in [
        None,
        Some(WindowInfo { pid: 9, ..WINDOW }),
        Some(WindowInfo { tid: 9, ..WINDOW }),
        Some(WindowInfo {
            visible: false,
            ..WINDOW
        }),
        Some(WindowInfo {
            minimized: true,
            ..WINDOW
        }),
        Some(WindowInfo {
            pid: std::process::id(),
            ..WINDOW
        }),
    ] {
        click_edit();
        WINDOW_INFO.set(changed);
        focus::release();
        WINDOW_INFO.set(Some(WINDOW));
        focus::release();
        assert_editing();
    }
    click_edit();
    FOREGROUND.set(FALLBACK);
    focus::release();
    assert_eq!(FOREGROUND.get(), FALLBACK);
    assert_eq!(RESTORES.get(), 0);
    click_edit();
    focus::on_activation(EDITOR, WPARAM(WA_INACTIVE as usize), LPARAM(0));
    focus::release();
    assert_editing();
}

#[test]
fn system_denial_consumes_the_return_without_reactivating() {
    click_edit();
    DENIED.set(true);
    focus::release();
    DENIED.set(false);
    focus::release();
    assert_eq!(FOREGROUND.get(), EDITOR);
    assert_eq!(RESTORES.get(), 1);
}

#[test]
fn fallback_editor_releases_only_once_even_on_reentrant_activation() {
    FOREGROUND.set(ORIGINAL);
    focus::before_edit(FALLBACK);
    FOREGROUND.set(FALLBACK);
    focus::before_edit(FALLBACK);
    focus::release();
    focus::release();
    assert_returned_once();
}
