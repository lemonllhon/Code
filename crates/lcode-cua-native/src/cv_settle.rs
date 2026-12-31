//! Local 96x54 pixel settle detection (48-tile brightness + Sobel gradient) &
//! pre-click 32x32 local patch verification (防弹窗/界面偏移误点).
//!
//! Zero external CV crates; runs in sub-millisecond pure Rust on raw RGBA or luma frames.

use serde::{Deserialize, Serialize};

pub const CV_WIDTH: usize = 96;
pub const CV_HEIGHT: usize = 54;
pub const TILE_COLS: usize = 8;
pub const TILE_ROWS: usize = 6;
pub const TILE_COUNT: usize = TILE_COLS * TILE_ROWS;

#[derive(Debug, Clone, PartialEq)]
pub struct TileSignature {
    pub luma: [f32; TILE_COUNT],
    pub edge: [f32; TILE_COUNT],
}

/// Downsamples an arbitrary RGBA8 frame into 96x54 luma and computes 48 tile (8x6)
/// mean brightness + Sobel horizontal/vertical gradient magnitude.
pub fn compute_96x54_signature(rgba: &[u8], width: usize, height: usize) -> Option<TileSignature> {
    if width == 0 || height == 0 || rgba.len() < width * height * 4 {
        return None;
    }
    let mut grid = [0.0f32; CV_WIDTH * CV_HEIGHT];
    for gy in 0..CV_HEIGHT {
        let sy = (gy * height) / CV_HEIGHT;
        for gx in 0..CV_WIDTH {
            let sx = (gx * width) / CV_WIDTH;
            let idx = (sy * width + sx) * 4;
            let r = rgba[idx] as f32;
            let g = rgba[idx + 1] as f32;
            let b = rgba[idx + 2] as f32;
            grid[gy * CV_WIDTH + gx] = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
        }
    }

    let tile_w = CV_WIDTH / TILE_COLS;
    let tile_h = CV_HEIGHT / TILE_ROWS;
    let mut luma = [0.0f32; TILE_COUNT];
    let mut edge = [0.0f32; TILE_COUNT];

    for tr in 0..TILE_ROWS {
        for tc in 0..TILE_COLS {
            let mut sum_l = 0.0f32;
            let mut sum_e = 0.0f32;
            let mut count = 0.0f32;
            for dy in 0..tile_h {
                let y = tr * tile_h + dy;
                let ym = y.saturating_sub(1);
                let yp = (y + 1).min(CV_HEIGHT - 1);
                for dx in 0..tile_w {
                    let x = tc * tile_w + dx;
                    let xm = x.saturating_sub(1);
                    let xp = (x + 1).min(CV_WIDTH - 1);
                    let c = grid[y * CV_WIDTH + x];
                    let gx_v = grid[y * CV_WIDTH + xp] - grid[y * CV_WIDTH + xm];
                    let gy_v = grid[yp * CV_WIDTH + x] - grid[ym * CV_WIDTH + x];
                    sum_l += c;
                    sum_e += gx_v.abs() + gy_v.abs();
                    count += 1.0;
                }
            }
            let tid = tr * TILE_COLS + tc;
            luma[tid] = sum_l / count;
            edge[tid] = sum_e / count;
        }
    }
    Some(TileSignature { luma, edge })
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileDiffReport {
    pub changed_tiles: usize,
    pub max_tile_delta: f32,
}

pub fn diff_signatures(
    a: &TileSignature,
    b: &TileSignature,
    tile_threshold: f32,
) -> TileDiffReport {
    let mut changed = 0usize;
    let mut max_delta = 0.0f32;
    for i in 0..TILE_COUNT {
        let dl = (a.luma[i] - b.luma[i]).abs();
        let de = (a.edge[i] - b.edge[i]).abs();
        let combined = dl + de * 0.5;
        if combined > max_delta {
            max_delta = combined;
        }
        if combined >= tile_threshold {
            changed += 1;
        }
    }
    TileDiffReport {
        changed_tiles: changed,
        max_tile_delta: max_delta,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SettlePhase {
    WaitingMotion,
    InMotion,
    Settled,
}

#[derive(Debug, Clone)]
pub struct CvSettleWatcher {
    prev: Option<TileSignature>,
    phase: SettlePhase,
    quiet_frames: u32,
    required_quiet_frames: u32,
    tile_threshold: f32,
}

impl Default for CvSettleWatcher {
    fn default() -> Self {
        Self::new(2, 0.045)
    }
}

impl CvSettleWatcher {
    pub fn new(required_quiet_frames: u32, tile_threshold: f32) -> Self {
        Self {
            prev: None,
            phase: SettlePhase::WaitingMotion,
            quiet_frames: 0,
            required_quiet_frames: required_quiet_frames.max(1),
            tile_threshold,
        }
    }

    pub fn observe(&mut self, sig: TileSignature) -> SettlePhase {
        if let Some(prev) = &self.prev {
            let diff = diff_signatures(prev, &sig, self.tile_threshold);
            if diff.changed_tiles > 0 {
                self.phase = SettlePhase::InMotion;
                self.quiet_frames = 0;
            } else {
                self.quiet_frames = self.quiet_frames.saturating_add(1);
                if self.quiet_frames >= self.required_quiet_frames {
                    self.phase = SettlePhase::Settled;
                }
            }
        }
        self.prev = Some(sig);
        self.phase
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPatchVerifyResult {
    pub matched: bool,
    pub reason: String,
    pub mean_abs_diff: f32,
}

/// Pre-click verification: refuses click if foreground window handle changed or local target
/// patch drifted (e.g. sudden popup/toast covered the button since the screenshot).
pub fn verify_pre_click_patch(
    expected_window_id: u64,
    live_window_id: u64,
    baseline_patch_luma: &[u8],
    live_patch_luma: &[u8],
    max_mean_abs_diff: f32,
) -> LocalPatchVerifyResult {
    if expected_window_id != live_window_id {
        return LocalPatchVerifyResult {
            matched: false,
            reason: "foreground_window_changed".into(),
            mean_abs_diff: 1.0,
        };
    }
    if baseline_patch_luma.is_empty() || baseline_patch_luma.len() != live_patch_luma.len() {
        return LocalPatchVerifyResult {
            matched: false,
            reason: "patch_size_mismatch".into(),
            mean_abs_diff: 1.0,
        };
    }
    let sum: f32 = baseline_patch_luma
        .iter()
        .zip(live_patch_luma.iter())
        .map(|(&a, &b)| (a as f32 - b as f32).abs() / 255.0)
        .sum();
    let mad = sum / baseline_patch_luma.len() as f32;
    if mad > max_mean_abs_diff {
        return LocalPatchVerifyResult {
            matched: false,
            reason: "target_patch_changed".into(),
            mean_abs_diff: mad,
        };
    }
    LocalPatchVerifyResult {
        matched: true,
        reason: "ok".into(),
        mean_abs_diff: mad,
    }
}
