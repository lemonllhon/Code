//! Per-action Windows handoff guard. Never dispatches a gesture.
use std::cell::Cell;
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::thread::{self, JoinHandle};

use lcode_cua_native::human_yield::DEFAULT_RESUME_IDLE_MS;
use lcode_cua_native::pointer_lease::{
    decide_end_lease_restore, PointerLeaseBeginOutcome, PointerLeaseEndOutcome, ScreenPoint,
    LCODE_INJECTED_EXTRA_INFO,
};
use serde::Deserialize;
use serde_json::json;
use windows::Win32::{
    Foundation::{
        CloseHandle, HANDLE, HINSTANCE, LPARAM, LRESULT, POINT, WAIT_ABANDONED, WAIT_FAILED,
        WAIT_OBJECT_0, WPARAM,
    },
    System::{
        LibraryLoader::GetModuleHandleW,
        SystemInformation::GetTickCount,
        Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
    },
    UI::{
        HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO, VK_CONTROL, VK_LBUTTON, VK_LWIN,
            VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_RWIN, VK_SHIFT, VK_XBUTTON1, VK_XBUTTON2,
        },
        WindowsAndMessaging::{
            CallNextHookEx, GetPhysicalCursorPos, GetSystemMetrics, MsgWaitForMultipleObjectsEx,
            PeekMessageW, SetPhysicalCursorPos, SetWindowsHookExW, UnhookWindowsHookEx, HHOOK,
            KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT,
            MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
            SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_MOUSEMOVE,
            WM_QUIT,
        },
    },
};

// 只在本次动作的消息线程内保留介入与系统注入标志。回调不读键值、坐标、窗口或文本，
// 不做 IPC，不拦截用户事件。Helper 1.0.10 的系统注入即使没有自定义标记也必须排除。
// 修复原因：光电鼠标在桌面微颤或高 DPI 下轻微触碰会发出非注入 WM_MOUSEMOVE，此前 12px 阈值在
// 150%+ 缩放屏幕上仅 8 逻辑像素仍容易误杀点击；提高到 24 物理像素抗抖，按键/滚轮/键盘仍零容忍立即让权。
const MOUSE_MOVE_DEADZONE_PX: i32 = 24;
const PRE_LEASE_RELEASE_GRACE_MS: u32 = 320;

thread_local! {
    static HUMAN_INPUT: Cell<bool> = const { Cell::new(false) };
    static INJECTED_POINTER: Cell<bool> = const { Cell::new(false) };
    static MOVE_ANCHOR: Cell<Option<(i32, i32)>> = const { Cell::new(None) };
}

fn observe(injected: bool, extra: usize) {
    if !injected && extra != LCODE_INJECTED_EXTRA_INFO {
        HUMAN_INPUT.set(true);
    }
}

fn observe_mouse_move(injected: bool, extra: usize, x: i32, y: i32) {
    if injected || extra == LCODE_INJECTED_EXTRA_INFO {
        // 注入移动后刷新锚点，防止下一次非注入采样把注入位移误算成人工位移。
        MOVE_ANCHOR.set(Some((x, y)));
        return;
    }
    match MOVE_ANCHOR.get() {
        None => MOVE_ANCHOR.set(Some((x, y))),
        Some((ax, ay)) => {
            if (x - ax).abs() >= MOUSE_MOVE_DEADZONE_PX || (y - ay).abs() >= MOUSE_MOVE_DEADZONE_PX
            {
                HUMAN_INPUT.set(true);
            }
        }
    }
}

unsafe extern "system" fn mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == 0 && l.0 != 0 {
        let msg = &*(l.0 as *const MSLLHOOKSTRUCT);
        let injected = msg.flags & LLMHF_INJECTED != 0;
        if injected {
            INJECTED_POINTER.set(true);
        }
        if w.0 as u32 == WM_MOUSEMOVE {
            observe_mouse_move(injected, msg.dwExtraInfo, msg.pt.x, msg.pt.y);
        } else {
            observe(injected, msg.dwExtraInfo);
        }
    }
    CallNextHookEx(None, code, w, l)
}

unsafe extern "system" fn keyboard(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == 0 && l.0 != 0 {
        let msg = &*(l.0 as *const KBDLLHOOKSTRUCT);
        observe(msg.flags.contains(LLKHF_INJECTED), msg.dwExtraInfo);
    }
    CallNextHookEx(None, code, w, l)
}

struct Hook(HHOOK);
impl Drop for Hook {
    fn drop(&mut self) {
        unsafe {
            let _ = UnhookWindowsHookEx(self.0);
        }
    }
}

fn arm() -> Result<(Hook, Hook), String> {
    unsafe {
        // 在独立短生命周期线程中使用物理像素，避免混合 DPI 将目标投射到错误屏幕。
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let module = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        let module = Some(HINSTANCE(module.0));
        let pointer = Hook(
            SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0)
                .map_err(|e| format!("pointer_watch_failed:{e}"))?,
        );
        let keys = Hook(
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), module, 0)
                .map_err(|e| format!("keyboard_watch_failed:{e}"))?,
        );
        Ok((pointer, keys))
    }
}

fn user_holding_input() -> bool {
    [
        VK_LBUTTON,
        VK_MBUTTON,
        VK_RBUTTON,
        VK_XBUTTON1,
        VK_XBUTTON2,
        VK_SHIFT,
        VK_CONTROL,
        VK_MENU,
        VK_LWIN,
        VK_RWIN,
    ]
    .iter()
    .any(|key| unsafe { GetAsyncKeyState(key.0 as i32) < 0 })
}

pub fn idle_after_yield() -> bool {
    // 让权后立即解挂。下次申请时仅向系统查询会话空闲时长，避免后台继续监听。
    let mut last = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        GetLastInputInfo(&mut last).as_bool()
            && u64::from(GetTickCount().wrapping_sub(last.dwTime)) >= DEFAULT_RESUME_IDLE_MS
    }
}

fn cursor() -> Result<ScreenPoint, String> {
    let mut p = POINT::default();
    unsafe {
        GetPhysicalCursorPos(&mut p).map_err(|e| e.to_string())?;
    }
    Ok(ScreenPoint { x: p.x, y: p.y })
}

fn intervention() -> bool {
    // PeekMessageW 同步处理尚在队列中的低级回调，尤其是 end 与最后一个手动输入相邻时。
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            if msg.message == WM_QUIT {
                return true;
            }
        }
    }
    HUMAN_INPUT.get()
}

fn wait_for_input(ms: u32) -> bool {
    unsafe {
        MsgWaitForMultipleObjectsEx(None, ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE) != WAIT_FAILED
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finish {
    pub lease_id: u64,
    pub restore: bool,
    expected_target: Option<ScreenPoint>,
}

type Outcome = Result<PointerLeaseEndOutcome, String>;

fn allow_restore(confirmed: bool, interrupted: bool, target_known: bool, injected: bool) -> bool {
    // 无可靠屏幕坐标时，只有观察到系统指针注入才允许将位移归因给 Helper。
    confirmed && !interrupted && (target_known || injected)
}

fn finish(origin: ScreenPoint, command: Finish) -> Outcome {
    let after = cursor()?;
    let bounds = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    let result = decide_end_lease_restore(origin, after, command.expected_target, bounds);
    // 旧实现仅靠动作前后的坐标差猜测，长拖动时可能把已被用户接管的鼠标拽回。
    // 最后一次检查要在归位前，事件曾发生即放弃，即便终点恰好仍在目标附近。
    let yielded_to_human = intervention();
    if !allow_restore(
        command.restore,
        yielded_to_human,
        command.expected_target.is_some(),
        INJECTED_POINTER.get(),
    ) || bounds.2 <= 0
        || bounds.3 <= 0
    {
        return Ok(PointerLeaseEndOutcome {
            restored: false,
            restored_to: after,
            user_delta: ScreenPoint { x: 0, y: 0 },
            yielded_to_human,
        });
    }
    if result.restored {
        unsafe {
            SetPhysicalCursorPos(result.restored_to.x, result.restored_to.y)
                .map_err(|e| format!("pointer_restore_failed:{e}"))?;
        }
    }
    Ok(result)
}

enum Command {
    Finish(Finish),
    Yield,
}

fn watch(id: u64, ready: Sender<PointerLeaseBeginOutcome>, end: Receiver<Command>) -> Outcome {
    // 修复原因：用户刚点击悬浮窗按钮（如「允许一次」/「发送」）后立即进入下一次点击时，
    // 手指可能在 50~250ms 内尚未完全松开左键；短暂等待按键自然释放再挂钩，避免首帧误判接管。
    let mut waited_ms = 0u32;
    while user_holding_input() && waited_ms < PRE_LEASE_RELEASE_GRACE_MS {
        thread::sleep(std::time::Duration::from_millis(20));
        waited_ms += 20;
    }
    HUMAN_INPUT.set(false);
    INJECTED_POINTER.set(false);
    MOVE_ANCHOR.set(None);
    let hooks = arm()?;
    let origin = cursor()?;
    MOVE_ANCHOR.set(Some((origin.x, origin.y)));
    let interrupted = user_holding_input() || !wait_for_input(12) || intervention();
    ready
        .send(PointerLeaseBeginOutcome {
            lease_id: id,
            origin_before: origin,
            user_delta: ScreenPoint { x: 0, y: 0 },
            yielded_to_human: interrupted,
        })
        .map_err(|_| "lease_disconnected".to_string())?;
    if !interrupted {
        loop {
            if intervention() {
                break;
            }
            match end.try_recv() {
                Ok(Command::Finish(command)) => return finish(origin, command),
                Ok(Command::Yield) => break,
                Err(TryRecvError::Disconnected) => return Err("lease_disconnected".into()),
                Err(TryRecvError::Empty) => {}
            }
            // Win32 输入立即唤醒。8ms 仅限制空闲时对结束通道的等待。
            if !wait_for_input(8) {
                break;
            }
        }
        drop(hooks);
        super::write_frame(&json!({ "event": "human_input", "leaseId": id }))
            .map_err(|e| e.to_string())?;
    }
    Ok(PointerLeaseEndOutcome {
        restored: false,
        restored_to: origin,
        user_delta: ScreenPoint { x: 0, y: 0 },
        yielded_to_human: true,
    })
}

// 每个 node_repl 可各自拉起一个原生进程。互斥范围必须覆盖同一 Windows 登录会话，
// 直到原执行者返回、归位完成或明确取消。零等待拒绝并发，绝不排队重放旧动作。
struct SessionGuard(HANDLE);

impl SessionGuard {
    fn acquire(name: windows::core::PCWSTR) -> Result<Self, String> {
        unsafe {
            let handle = CreateMutexW(None, false, name).map_err(|e| e.to_string())?;
            match WaitForSingleObject(handle, 0) {
                WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Self(handle)),
                _ => {
                    let _ = CloseHandle(handle);
                    Err("pointer_lease_busy".into())
                }
            }
        }
    }
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

pub struct ActiveLease {
    pub id: u64,
    _session: SessionGuard,
    finish: Sender<Command>,
    worker: JoinHandle<Outcome>,
}

impl ActiveLease {
    pub fn begin(id: u64) -> Result<(Self, PointerLeaseBeginOutcome), String> {
        let session = SessionGuard::acquire(windows::core::w!("Local\\LCode.Cua.PointerLease.v2"))?;
        let (tx, rx) = mpsc::channel();
        let (finish, end) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("pointer-lease".into())
            .spawn(move || watch(id, tx, end))
            .map_err(|e| e.to_string())?;
        let ready = rx
            .recv()
            .map_err(|_| "native_watch_unavailable".to_string())?;
        Ok((
            Self {
                id,
                _session: session,
                finish,
                worker,
            },
            ready,
        ))
    }

    pub fn end(self, command: Finish) -> Outcome {
        // 介入事件可能已提前终止线程。join 返回的真实结果优先，不能补做归位。
        let _ = self.finish.send(Command::Finish(command));
        self.worker
            .join()
            .map_err(|_| "native_watch_exited".to_string())?
    }

    pub fn report_intervention(&self) {
        let _ = self.finish.send(Command::Yield);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_physical_input_is_latched_even_between_two_injected_events() {
        HUMAN_INPUT.set(false);
        observe(true, 0);
        observe(false, LCODE_INJECTED_EXTRA_INFO);
        assert!(!HUMAN_INPUT.get());
        observe(false, 0);
        observe(true, LCODE_INJECTED_EXTRA_INFO);
        assert!(HUMAN_INPUT.get());
    }

    #[test]
    fn mouse_move_deadzone_ignores_sensor_jitter_but_yields_on_real_motion() {
        HUMAN_INPUT.set(false);
        MOVE_ANCHOR.set(Some((500, 500)));
        observe_mouse_move(false, 0, 506, 496);
        observe_mouse_move(false, 0, 518, 515);
        assert!(!HUMAN_INPUT.get());
        observe_mouse_move(true, 0, 900, 900);
        observe_mouse_move(false, 0, 910, 905);
        assert!(!HUMAN_INPUT.get());
        observe_mouse_move(false, 0, 926, 905);
        assert!(HUMAN_INPUT.get());
    }

    #[test]
    fn exclusive_session_guard_rejects_an_overlap_then_releases() {
        const NAME: windows::core::PCWSTR = windows::core::w!("Local\\LCode.Cua.PointerLease.Test");
        let lease = SessionGuard::acquire(NAME).unwrap();
        let conflicting = thread::spawn(|| SessionGuard::acquire(NAME).err())
            .join()
            .unwrap();
        assert_eq!(conflicting.as_deref(), Some("pointer_lease_busy"));
        drop(lease);
        assert!(thread::spawn(|| SessionGuard::acquire(NAME).is_ok())
            .join()
            .unwrap());
    }

    #[test]
    fn unverified_target_requires_injected_pointer_evidence_and_no_user_input() {
        assert!(!allow_restore(true, false, false, false));
        assert!(!allow_restore(true, true, true, true));
        assert!(!allow_restore(false, false, true, true));
        assert!(allow_restore(true, false, false, true));
        assert!(allow_restore(true, false, true, false));
    }
}
