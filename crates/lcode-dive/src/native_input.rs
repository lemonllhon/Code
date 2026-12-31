//! Borderless owned Win32 `EDIT` overlay for native IME (Chinese/CJK), selection, and paste.
//!
//! Because `WS_EX_LAYERED` windows painted via `UpdateLayeredWindow` cannot host ordinary child
//! controls directly, this module mounts an owned borderless popup container with a native `EDIT`
//! control positioned precisely over the Dynamic Island's draft box (inspired by SayHand's
//! borderless Win32 input approach, implemented cleanly without `Win32_UI_Input_KeyboardAndMouse`).

pub(crate) mod focus;
#[cfg(test)]
pub(crate) mod focus_tests;

use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateFontW, CreateSolidBrush, DeleteObject, InvalidateRect, SetBkColor, SetTextColor,
    CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, FF_SWISS, FW_NORMAL,
    HBRUSH, HDC, HFONT, OUT_DEFAULT_PRECIS,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, CreateWindowExW, DefWindowProcW, DestroyWindow, GetWindowLongPtrW,
    GetWindowTextLengthW, GetWindowTextW, PostMessageW, RegisterClassW, SendMessageW,
    SetForegroundWindow, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, SetWindowTextW,
    ShowWindow, GWLP_WNDPROC, HMENU, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE, WDA_EXCLUDEFROMCAPTURE, WINDOW_EX_STYLE, WINDOW_STYLE,
    WM_ACTIVATE, WM_APP, WM_COMMAND, WM_CTLCOLOREDIT, WM_KEYDOWN, WM_KEYUP, WM_KILLFOCUS,
    WM_MOUSEACTIVATE, WM_MOUSEWHEEL, WM_NCDESTROY, WM_SETFONT, WNDCLASSW, WNDPROC, WS_CHILD,
    WS_CLIPCHILDREN, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP, WS_TABSTOP, WS_VISIBLE,
};

pub const WM_INPUT_SUBMIT: u32 = WM_APP + 10;
pub const WM_INPUT_ESCAPE: u32 = WM_APP + 11;
pub const WM_INPUT_CHANGED: u32 = WM_APP + 12;

const ES_MULTILINE: u32 = 0x0004;
const ES_AUTOVSCROLL: u32 = 0x0040;
const ES_WANTRETURN: u32 = 0x1000;
const EN_CHANGE: u32 = 0x0300;
const EM_SETSEL: u32 = 0x00B1;
const EM_LINESCROLL: u32 = 0x00B6;
const WM_NEXTDLGCTL: u32 = 0x0028;
const WM_IME_STARTCOMPOSITION: u32 = 0x010D;
const WM_IME_ENDCOMPOSITION: u32 = 0x010E;
const VK_SHIFT: usize = 0x10;
const VK_RETURN: usize = 0x0D;
const VK_ESCAPE: usize = 0x1B;
const EDIT_CTRL_ID: usize = 1001;

struct InputColors {
    bg_rgb: (u8, u8, u8),
    fg_rgb: (u8, u8, u8),
    brush: isize,
}

static OWNER_HWND: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
static SHIFT_DOWN: AtomicBool = AtomicBool::new(false);
static IME_COMPOSING: AtomicBool = AtomicBool::new(false);
static SUPPRESS_CHANGE: AtomicBool = AtomicBool::new(false);
static COLORS: OnceLock<Mutex<InputColors>> = OnceLock::new();

thread_local! {
    static ORIG_EDIT_PROC: Cell<WNDPROC> = const { Cell::new(None) };
}

fn colorref(rgb: (u8, u8, u8)) -> COLORREF {
    COLORREF((rgb.0 as u32) | ((rgb.1 as u32) << 8) | ((rgb.2 as u32) << 16))
}

fn colors_slot() -> &'static Mutex<InputColors> {
    COLORS.get_or_init(|| {
        Mutex::new(InputColors {
            bg_rgb: (26, 28, 34),
            fg_rgb: (244, 246, 250),
            brush: 0,
        })
    })
}

fn notify_owner(msg: u32) {
    let raw = OWNER_HWND.load(Ordering::Acquire);
    if raw != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(raw as *mut _)), msg, WPARAM(0), LPARAM(0));
        }
    }
}

unsafe extern "system" fn container_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => {
            // 直接点击 EDIT 不会经过灵动岛的 DraftBox 分支，须在默认处理激活弹窗前留住原窗口。
            focus::before_edit(hwnd);
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_ACTIVATE => {
            focus::on_activation(hwnd, wparam, lparam);
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_NCDESTROY => {
            focus::discard(hwnd);
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_CTLCOLOREDIT => {
            let hdc = HDC(wparam.0 as *mut _);
            if let Ok(guard) = colors_slot().lock() {
                let _ = SetTextColor(hdc, colorref(guard.fg_rgb));
                let _ = SetBkColor(hdc, colorref(guard.bg_rgb));
                if guard.brush != 0 {
                    return LRESULT(guard.brush);
                }
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_COMMAND if ((wparam.0 >> 16) as u32) == EN_CHANGE => {
            if !SUPPRESS_CHANGE.load(Ordering::Acquire) {
                notify_owner(WM_INPUT_CHANGED);
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

unsafe extern "system" fn edit_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_KILLFOCUS => {
            // 切换应用时抬键及结束组词消息可能由新窗口接收。只清理本地编辑状态，不向系统发键。
            SHIFT_DOWN.store(false, Ordering::Release);
            IME_COMPOSING.store(false, Ordering::Release);
        }
        WM_IME_STARTCOMPOSITION => {
            IME_COMPOSING.store(true, Ordering::Release);
        }
        WM_IME_ENDCOMPOSITION => {
            IME_COMPOSING.store(false, Ordering::Release);
        }
        WM_KEYDOWN => {
            if wparam.0 == VK_SHIFT {
                SHIFT_DOWN.store(true, Ordering::Release);
            } else if wparam.0 == VK_RETURN
                && !SHIFT_DOWN.load(Ordering::Acquire)
                && !IME_COMPOSING.load(Ordering::Acquire)
            {
                notify_owner(WM_INPUT_SUBMIT);
                return LRESULT(0);
            } else if wparam.0 == VK_ESCAPE {
                notify_owner(WM_INPUT_ESCAPE);
                return LRESULT(0);
            }
        }
        WM_KEYUP if wparam.0 == VK_SHIFT => {
            SHIFT_DOWN.store(false, Ordering::Release);
        }
        WM_MOUSEWHEEL => {
            let delta = ((wparam.0 >> 16) & 0xFFFF) as i16;
            let lines = if delta > 0 { -2 } else { 2 };
            let _ = SendMessageW(hwnd, EM_LINESCROLL, Some(WPARAM(0)), Some(LPARAM(lines)));
            return LRESULT(0);
        }
        _ => {}
    }
    let orig = ORIG_EDIT_PROC.with(Cell::get);
    CallWindowProcW(orig, hwnd, msg, wparam, lparam)
}

pub struct NativeInputOverlay {
    container: isize,
    edit: isize,
    font: isize,
    last_font_px: i32,
    last_bg: (u8, u8, u8),
    last_fg: (u8, u8, u8),
    visible: bool,
}

impl NativeInputOverlay {
    fn container_hwnd(&self) -> HWND {
        HWND(self.container as *mut _)
    }

    fn edit_hwnd(&self) -> HWND {
        HWND(self.edit as *mut _)
    }

    pub fn create(
        owner: HWND,
        font_px: i32,
        bg_rgb: (u8, u8, u8),
        fg_rgb: (u8, u8, u8),
    ) -> Option<Self> {
        OWNER_HWND.store(owner.0 as isize, Ordering::Release);
        unsafe {
            let hinstance = GetModuleHandleW(None).ok()?;
            let class_name = w!("LCodeDiveInputOverlayClass");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(container_proc),
                hInstance: hinstance.into(),
                lpszClassName: class_name,
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            let container = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                class_name,
                w!(""),
                WS_POPUP | WS_CLIPCHILDREN,
                0,
                0,
                200,
                32,
                Some(owner),
                None,
                Some(hinstance.into()),
                None,
            )
            .ok()?;
            let _ = SetWindowDisplayAffinity(container, WDA_EXCLUDEFROMCAPTURE);

            let edit_style = WS_CHILD
                | WS_VISIBLE
                | WS_TABSTOP
                | WINDOW_STYLE(ES_MULTILINE | ES_AUTOVSCROLL | ES_WANTRETURN);
            let edit = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("EDIT"),
                w!(""),
                edit_style,
                0,
                0,
                200,
                32,
                Some(container),
                Some(HMENU(EDIT_CTRL_ID as *mut _)),
                Some(hinstance.into()),
                None,
            )
            .ok()?;

            let prev_proc_raw = GetWindowLongPtrW(edit, GWLP_WNDPROC);
            let prev_proc: WNDPROC = std::mem::transmute(prev_proc_raw);
            ORIG_EDIT_PROC.with(|slot| slot.set(prev_proc));
            SetWindowLongPtrW(edit, GWLP_WNDPROC, edit_subclass_proc as *const () as isize);

            let mut overlay = Self {
                container: container.0 as isize,
                edit: edit.0 as isize,
                font: 0,
                last_font_px: 0,
                last_bg: (0, 0, 0),
                last_fg: (0, 0, 0),
                visible: false,
            };
            overlay.apply_style(font_px, bg_rgb, fg_rgb);
            let _ = ShowWindow(container, SW_HIDE);
            Some(overlay)
        }
    }

    pub fn apply_style(&mut self, font_px: i32, bg_rgb: (u8, u8, u8), fg_rgb: (u8, u8, u8)) {
        let clamped_px = font_px.clamp(11, 40);
        if self.last_font_px != clamped_px {
            unsafe {
                let new_font = CreateFontW(
                    -clamped_px,
                    0,
                    0,
                    0,
                    FW_NORMAL.0 as i32,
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
                let _ = SendMessageW(
                    self.edit_hwnd(),
                    WM_SETFONT,
                    Some(WPARAM(new_font.0 as usize)),
                    Some(LPARAM(1)),
                );
                let old = self.font;
                self.font = new_font.0 as isize;
                if old != 0 {
                    let _ = DeleteObject(HFONT(old as *mut _).into());
                }
            }
            self.last_font_px = clamped_px;
        }
        if self.last_bg != bg_rgb || self.last_fg != fg_rgb {
            unsafe {
                let new_brush = CreateSolidBrush(colorref(bg_rgb));
                if let Ok(mut guard) = colors_slot().lock() {
                    let old_brush = guard.brush;
                    guard.bg_rgb = bg_rgb;
                    guard.fg_rgb = fg_rgb;
                    guard.brush = new_brush.0 as isize;
                    if old_brush != 0 {
                        let _ = DeleteObject(HBRUSH(old_brush as *mut _).into());
                    }
                }
                let _ = InvalidateRect(Some(self.edit_hwnd()), None, true);
            }
            self.last_bg = bg_rgb;
            self.last_fg = fg_rgb;
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sync_bounds(
        &mut self,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        visible: bool,
        always_on_top: bool,
        activate: bool,
    ) {
        unsafe {
            let container = self.container_hwnd();
            let edit = self.edit_hwnd();
            if !visible {
                if self.visible {
                    let _ = ShowWindow(container, SW_HIDE);
                    self.visible = false;
                }
                return;
            }
            let z = if always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            let w = w.max(40);
            let h = h.max(20);
            let flags = if activate {
                // SetWindowPos 本身就可能激活顶层弹窗，不能等到 SetForegroundWindow 后再记录。
                focus::before_edit(container);
                SWP_SHOWWINDOW
            } else {
                SWP_NOACTIVATE | SWP_SHOWWINDOW
            };
            let _ = SetWindowPos(container, Some(z), x, y, w, h, flags);
            let _ = SetWindowPos(edit, None, 0, 0, w, h, SWP_NOACTIVATE);
            if !self.visible {
                let _ = ShowWindow(
                    container,
                    if activate { SW_SHOW } else { SW_SHOWNOACTIVATE },
                );
                self.visible = true;
            }
            if activate {
                let _ = SetForegroundWindow(container);
                let _ = SendMessageW(
                    container,
                    WM_NEXTDLGCTL,
                    Some(WPARAM(edit.0 as usize)),
                    Some(LPARAM(1)),
                );
            }
        }
    }

    pub fn read_text(&self) -> String {
        unsafe {
            let edit = self.edit_hwnd();
            let len = GetWindowTextLengthW(edit);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            let copied = GetWindowTextW(edit, &mut buf);
            String::from_utf16_lossy(&buf[..copied as usize]).replace("\r\n", "\n")
        }
    }

    pub fn set_text(&self, text: &str) {
        let current = self.read_text();
        if current == text {
            return;
        }
        let crlf = text.replace('\n', "\r\n");
        let wide: Vec<u16> = crlf.encode_utf16().chain(std::iter::once(0)).collect();
        SUPPRESS_CHANGE.store(true, Ordering::Release);
        unsafe {
            let edit = self.edit_hwnd();
            let _ = SetWindowTextW(edit, windows::core::PCWSTR(wide.as_ptr()));
            let end = wide.len().saturating_sub(1);
            let _ = SendMessageW(
                edit,
                EM_SETSEL,
                Some(WPARAM(end)),
                Some(LPARAM(end as isize)),
            );
        }
        SUPPRESS_CHANGE.store(false, Ordering::Release);
    }

    pub fn destroy(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.container_hwnd());
            if self.font != 0 {
                let _ = DeleteObject(HFONT(self.font as *mut _).into());
                self.font = 0;
            }
            if let Ok(mut guard) = colors_slot().lock() {
                if guard.brush != 0 {
                    let _ = DeleteObject(HBRUSH(guard.brush as *mut _).into());
                    guard.brush = 0;
                }
            }
        }
        OWNER_HWND.store(0, Ordering::Release);
    }
}

#[test]
fn input_focus_loss_discards_local_modifiers_and_composition() {
    unsafe extern "system" fn original(_: HWND, _: u32, _: WPARAM, _: LPARAM) -> LRESULT {
        LRESULT(9)
    }
    ORIG_EDIT_PROC.with(|slot| slot.set(Some(original)));
    SHIFT_DOWN.store(true, Ordering::Release);
    IME_COMPOSING.store(true, Ordering::Release);
    let result = unsafe { edit_subclass_proc(HWND::default(), WM_KILLFOCUS, WPARAM(0), LPARAM(0)) };
    ORIG_EDIT_PROC.with(|slot| slot.set(None));
    assert_eq!(result.0, 9);
    assert!(!SHIFT_DOWN.load(Ordering::Acquire));
    assert!(!IME_COMPOSING.load(Ordering::Acquire));
}
