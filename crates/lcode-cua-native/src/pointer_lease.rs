//! Pointer Lease (不抢鼠标瞬借系统指针).
//!
//! Only borrows the OS system cursor for the millisecond of clicking, tags injected
//! events with `LCODE_INJECTED_EXTRA_INFO`, and restores the cursor immediately with
//! user displacement compensation so the user never feels the mouse being stolen.

use serde::{Deserialize, Serialize};

/// Magic tag embedded in `dwExtraInfo` so Human-Yield distinguishes LCode's own clicks from user input.
pub const LCODE_INJECTED_EXTRA_INFO: usize = 0x4C43_4456;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeaseMouseButton {
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerLeaseOutcome {
    pub clicked_at: ScreenPoint,
    pub origin_before: ScreenPoint,
    pub restored_to: ScreenPoint,
    pub user_delta: ScreenPoint,
    pub yielded_to_human: bool,
}

/// Computes the restored cursor coordinate after a brief click lease, preserving any
/// concurrent movement the human made during the lease window.
pub fn compute_compensated_restore(
    origin_before: ScreenPoint,
    target: ScreenPoint,
    observed_after_click: ScreenPoint,
    virtual_bounds: (i32, i32, i32, i32),
) -> (ScreenPoint, ScreenPoint) {
    let dx = observed_after_click.x.saturating_sub(target.x);
    let dy = observed_after_click.y.saturating_sub(target.y);
    let (vx, vy, vw, vh) = virtual_bounds;
    let max_x = vx.saturating_add(vw.saturating_sub(1).max(0));
    let max_y = vy.saturating_add(vh.saturating_sub(1).max(0));
    let restored = ScreenPoint {
        x: origin_before.x.saturating_add(dx).clamp(vx, max_x),
        y: origin_before.y.saturating_add(dy).clamp(vy, max_y),
    };
    (restored, ScreenPoint { x: dx, y: dy })
}

/// Returns true if the human moved the pointer significantly while waiting for a quiet lease slot.
pub fn human_pointer_busy(a: ScreenPoint, b: ScreenPoint, threshold_px: i32) -> bool {
    let dx = (b.x - a.x).abs();
    let dy = (b.y - a.y).abs();
    dx > threshold_px || dy > threshold_px
}

#[cfg(windows)]
pub fn execute_pointer_lease_click(
    target: ScreenPoint,
    button: LeaseMouseButton,
    click_count: u8,
) -> Result<PointerLeaseOutcome, String> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEINPUT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetSystemMetrics, SetCursorPos, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };

    unsafe {
        let mut p0 = POINT::default();
        GetCursorPos(&mut p0).map_err(|e| format!("GetCursorPos failed: {e}"))?;
        let origin_before = ScreenPoint { x: p0.x, y: p0.y };

        // Wait briefly if human is actively sweeping the mouse, yield if still moving.
        std::thread::sleep(std::time::Duration::from_millis(12));
        let mut p1 = POINT::default();
        let _ = GetCursorPos(&mut p1);
        if human_pointer_busy(origin_before, ScreenPoint { x: p1.x, y: p1.y }, 14) {
            return Ok(PointerLeaseOutcome {
                clicked_at: target,
                origin_before,
                restored_to: ScreenPoint { x: p1.x, y: p1.y },
                user_delta: ScreenPoint {
                    x: p1.x - origin_before.x,
                    y: p1.y - origin_before.y,
                },
                yielded_to_human: true,
            });
        }

        let (down_flag, up_flag) = match button {
            LeaseMouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            LeaseMouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            LeaseMouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        };

        SetCursorPos(target.x, target.y).map_err(|e| format!("SetCursorPos failed: {e}"))?;
        let count = click_count.clamp(1, 3);
        for _ in 0..count {
            let inputs = [
                INPUT {
                    r#type: INPUT_MOUSE,
                    Anonymous: INPUT_0 {
                        mi: MOUSEINPUT {
                            dwFlags: down_flag,
                            dwExtraInfo: LCODE_INJECTED_EXTRA_INFO,
                            ..Default::default()
                        },
                    },
                },
                INPUT {
                    r#type: INPUT_MOUSE,
                    Anonymous: INPUT_0 {
                        mi: MOUSEINPUT {
                            dwFlags: up_flag,
                            dwExtraInfo: LCODE_INJECTED_EXTRA_INFO,
                            ..Default::default()
                        },
                    },
                },
            ];
            let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
            if sent != inputs.len() as u32 {
                let _ = SetCursorPos(origin_before.x, origin_before.y);
                return Err("SendInput rejected click event".into());
            }
        }

        let mut after = POINT::default();
        let _ = GetCursorPos(&mut after);
        let bounds = (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        );
        let (restored_to, user_delta) = compute_compensated_restore(
            origin_before,
            target,
            ScreenPoint {
                x: after.x,
                y: after.y,
            },
            bounds,
        );
        let _ = SetCursorPos(restored_to.x, restored_to.y);

        Ok(PointerLeaseOutcome {
            clicked_at: target,
            origin_before,
            restored_to,
            user_delta,
            yielded_to_human: false,
        })
    }
}
