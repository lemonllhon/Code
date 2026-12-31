//! Human-Yield Auto-Pause & Resume state machine (人手介入自动让权、停手自动续做).
//!
//! Ignores our own injected input tagged with `LCODE_INJECTED_EXTRA_INFO`.
//! Immediately yields control when the user clicks, presses a key, or deliberately moves
//! the mouse, and marks the turn ready to resume after `resume_idle_ms` (default 3,000 ms).

use serde::{Deserialize, Serialize};

use crate::pointer_lease::LCODE_INJECTED_EXTRA_INFO;

// 修复原因：此前 3 秒停手冷却过长，用户在小窗点完按钮抬手或轻碰鼠标后紧接着的下一击会连环触发
// paused_by_user；改为 1200ms 在保持人工即时让权的同时显著降低连续操作误锁。
pub const DEFAULT_RESUME_IDLE_MS: u64 = 1_200;
pub const HUMAN_MOVE_THRESHOLD_PX: i32 = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HumanInputKind {
    MouseMove { dx: i32, dy: i32 },
    MouseClick,
    KeyPress,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum YieldState {
    Active,
    PausedByUser {
        paused_at_ms: u64,
        last_human_input_ms: u64,
        resume_after_ms: u64,
    },
    ReadyToResume {
        paused_at_ms: u64,
        idle_since_ms: u64,
    },
    Released,
}

#[derive(Debug, Clone)]
pub struct HumanYieldTracker {
    state: YieldState,
    resume_idle_ms: u64,
}

impl Default for HumanYieldTracker {
    fn default() -> Self {
        Self::new(DEFAULT_RESUME_IDLE_MS)
    }
}

impl HumanYieldTracker {
    pub fn new(resume_idle_ms: u64) -> Self {
        Self {
            state: YieldState::Active,
            resume_idle_ms: resume_idle_ms.max(500),
        }
    }

    pub fn state(&self) -> YieldState {
        self.state
    }

    pub fn can_execute(&self) -> bool {
        matches!(self.state, YieldState::Active)
    }

    /// Observes a low-level input event; injected events carrying `LCODE_INJECTED_EXTRA_INFO`
    /// are ignored so LCode never pauses itself.
    pub fn observe_input(
        &mut self,
        kind: HumanInputKind,
        extra_info: usize,
        now_ms: u64,
    ) -> YieldState {
        if extra_info == LCODE_INJECTED_EXTRA_INFO || self.state == YieldState::Released {
            return self.state;
        }
        let significant = match kind {
            HumanInputKind::MouseClick | HumanInputKind::KeyPress => true,
            HumanInputKind::MouseMove { dx, dy } => {
                dx.unsigned_abs().max(dy.unsigned_abs()) >= HUMAN_MOVE_THRESHOLD_PX as u32
            }
        };
        if !significant {
            return self.state;
        }
        self.pause(now_ms)
    }

    /// Live hooks report presence only, without retaining the key or pointer event.
    pub fn pause(&mut self, now_ms: u64) -> YieldState {
        let paused_at = match self.state {
            YieldState::PausedByUser { paused_at_ms, .. }
            | YieldState::ReadyToResume { paused_at_ms, .. } => paused_at_ms,
            YieldState::Active => now_ms,
            YieldState::Released => return self.state,
        };
        self.state = YieldState::PausedByUser {
            paused_at_ms: paused_at,
            last_human_input_ms: now_ms,
            resume_after_ms: now_ms.saturating_add(self.resume_idle_ms),
        };
        self.state
    }

    pub fn poll(&mut self, now_ms: u64) -> YieldState {
        if let YieldState::PausedByUser {
            paused_at_ms,
            last_human_input_ms,
            resume_after_ms,
        } = self.state
        {
            if now_ms >= resume_after_ms {
                self.state = YieldState::ReadyToResume {
                    paused_at_ms,
                    idle_since_ms: last_human_input_ms,
                };
            }
        }
        self.state
    }

    pub fn acknowledge_resume(&mut self) -> bool {
        if matches!(self.state, YieldState::ReadyToResume { .. }) {
            self.state = YieldState::Active;
            true
        } else {
            false
        }
    }

    pub fn release(&mut self) {
        self.state = YieldState::Released;
    }
}
