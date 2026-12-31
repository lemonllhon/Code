//! Only the authenticated CUA helper dispatches input. This module decides whether
//! the native guard can safely return a borrowed pointer to its original position.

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
pub struct PointerLeaseBeginOutcome {
    pub lease_id: u64,
    pub origin_before: ScreenPoint,
    pub user_delta: ScreenPoint,
    pub yielded_to_human: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PointerLeaseEndOutcome {
    pub yielded_to_human: bool,
    pub restored: bool,
    pub restored_to: ScreenPoint,
    pub user_delta: ScreenPoint,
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
    a.x.abs_diff(b.x).max(a.y.abs_diff(b.y)) > threshold_px.max(0) as u32
}

/// Decides whether the OS pointer moved because of a CUA click (and therefore should be restored
/// with user-displacement compensation) or remained untouched (e.g., background UIA click).
pub fn decide_end_lease_restore(
    origin_before: ScreenPoint,
    observed_after: ScreenPoint,
    expected_target: Option<ScreenPoint>,
    virtual_bounds: (i32, i32, i32, i32),
) -> PointerLeaseEndOutcome {
    if observed_after == origin_before {
        return PointerLeaseEndOutcome {
            yielded_to_human: false,
            restored: false,
            restored_to: origin_before,
            user_delta: ScreenPoint { x: 0, y: 0 },
        };
    }
    if let Some(target) = expected_target {
        let dist_x = observed_after.x.abs_diff(target.x);
        let dist_y = observed_after.y.abs_diff(target.y);
        if dist_x <= 96 && dist_y <= 96 {
            let (restored_to, user_delta) =
                compute_compensated_restore(origin_before, target, observed_after, virtual_bounds);
            return PointerLeaseEndOutcome {
                yielded_to_human: false,
                restored: true,
                restored_to,
                user_delta,
            };
        }
        return PointerLeaseEndOutcome {
            yielded_to_human: false,
            restored: false,
            restored_to: observed_after,
            user_delta: ScreenPoint { x: 0, y: 0 },
        };
    }
    if human_pointer_busy(observed_after, origin_before, 64) {
        return PointerLeaseEndOutcome {
            yielded_to_human: false,
            restored: true,
            restored_to: origin_before,
            user_delta: ScreenPoint { x: 0, y: 0 },
        };
    }
    PointerLeaseEndOutcome {
        yielded_to_human: false,
        restored: false,
        restored_to: observed_after,
        user_delta: ScreenPoint { x: 0, y: 0 },
    }
}
