//! 20-second RAM-only screen change replay ring buffer (内存变化回溯缓冲 · 零落盘).
//!
//! Inspired by SayHand's `replay.rs`: retains recently changed screen patches strictly in
//! volatile RAM for at most 20 seconds and 8 MiB, skipping protected/password surfaces, so
//! the model can inspect transient toasts/notifications that already vanished.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

pub const DEFAULT_REPLAY_TTL_MS: u64 = 20_000;
pub const DEFAULT_REPLAY_MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayPatchEntry {
    pub seq: u64,
    pub captured_at_ms: u64,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub window_title: String,
    pub summary: String,
    #[serde(skip_serializing)]
    pub payload_bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct RamReplayRing {
    entries: VecDeque<ReplayPatchEntry>,
    total_bytes: usize,
    max_bytes: usize,
    ttl_ms: u64,
    next_seq: u64,
}

impl Default for RamReplayRing {
    fn default() -> Self {
        Self::new(DEFAULT_REPLAY_TTL_MS, DEFAULT_REPLAY_MAX_BYTES)
    }
}

impl RamReplayRing {
    pub fn new(ttl_ms: u64, max_bytes: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            total_bytes: 0,
            max_bytes: max_bytes.max(1024),
            ttl_ms: ttl_ms.max(1000),
            next_seq: 1,
        }
    }

    pub fn evict_expired(&mut self, now_ms: u64) {
        while let Some(front) = self.entries.front() {
            if now_ms.saturating_sub(front.captured_at_ms) > self.ttl_ms {
                if let Some(removed) = self.entries.pop_front() {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.payload_bytes.len());
                }
            } else {
                break;
            }
        }
    }

    /// Records a transient changed patch in RAM only. Refuses protected/password windows.
    #[allow(clippy::too_many_arguments)]
    pub fn record_patch(
        &mut self,
        now_ms: u64,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        window_title: impl Into<String>,
        summary: impl Into<String>,
        payload_bytes: Vec<u8>,
        is_protected_surface: bool,
    ) -> Option<u64> {
        self.evict_expired(now_ms);
        if is_protected_surface || payload_bytes.len() > self.max_bytes {
            return None;
        }
        while self.total_bytes + payload_bytes.len() > self.max_bytes {
            if let Some(removed) = self.entries.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(removed.payload_bytes.len());
            } else {
                break;
            }
        }
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        self.total_bytes += payload_bytes.len();
        self.entries.push_back(ReplayPatchEntry {
            seq,
            captured_at_ms: now_ms,
            x,
            y,
            width,
            height,
            window_title: window_title.into(),
            summary: summary.into(),
            payload_bytes,
        });
        Some(seq)
    }

    pub fn query_since(&mut self, since_ms: u64, now_ms: u64) -> Vec<ReplayPatchEntry> {
        self.evict_expired(now_ms);
        self.entries
            .iter()
            .filter(|e| e.captured_at_ms >= since_ms)
            .cloned()
            .collect()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }
}
