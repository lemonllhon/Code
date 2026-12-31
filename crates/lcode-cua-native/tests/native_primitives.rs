use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use lcode_cua_native::cv_settle::{
    compute_96x54_signature, verify_pre_click_patch, CvSettleWatcher, SettlePhase,
};
use lcode_cua_native::human_yield::{HumanInputKind, HumanYieldTracker, YieldState};
use lcode_cua_native::pointer_lease::{
    compute_compensated_restore, decide_end_lease_restore, human_pointer_busy, ScreenPoint,
    LCODE_INJECTED_EXTRA_INFO,
};
use lcode_cua_native::replay_ring::RamReplayRing;
use serde_json::Value;

#[test]
fn pointer_lease_restores_cursor_with_human_displacement_compensation() {
    let origin = ScreenPoint { x: 400, y: 300 };
    let target = ScreenPoint { x: 1000, y: 600 };
    // Suppose the user nudged their mouse (+25, -10) during the millisecond of the click.
    let observed_after = ScreenPoint { x: 1025, y: 590 };
    let (restored, delta) =
        compute_compensated_restore(origin, target, observed_after, (0, 0, 1920, 1080));
    assert_eq!(delta, ScreenPoint { x: 25, y: -10 });
    assert_eq!(restored, ScreenPoint { x: 425, y: 290 });
    assert!(human_pointer_busy(
        origin,
        ScreenPoint { x: 420, y: 300 },
        14
    ));
    assert!(!human_pointer_busy(
        origin,
        ScreenPoint { x: 404, y: 302 },
        14
    ));

    // End-lease restores when OS cursor actually jumped to clicked target, but does NOT yank
    // back if a background UIA click left cursor near user's own movement.
    let restored_click =
        decide_end_lease_restore(origin, observed_after, Some(target), (0, 0, 1920, 1080));
    assert!(restored_click.restored);
    assert_eq!(restored_click.restored_to, ScreenPoint { x: 425, y: 290 });

    let untouched_uia = decide_end_lease_restore(
        origin,
        ScreenPoint { x: 430, y: 310 },
        Some(target),
        (0, 0, 1920, 1080),
    );
    assert!(!untouched_uia.restored);
    assert_eq!(untouched_uia.restored_to, ScreenPoint { x: 430, y: 310 });
}

#[test]
fn human_yield_ignores_own_injected_events_and_pauses_then_resumes_after_3s_idle() {
    let mut tracker = HumanYieldTracker::new(3_000);
    assert!(tracker.can_execute());

    // Own injected click does NOT pause.
    tracker.observe_input(HumanInputKind::MouseClick, LCODE_INJECTED_EXTRA_INFO, 1_000);
    assert!(tracker.can_execute());

    // Real user click pauses immediately.
    let paused = tracker.observe_input(HumanInputKind::MouseClick, 0, 1_500);
    assert!(matches!(paused, YieldState::PausedByUser { .. }));
    assert!(!tracker.can_execute());

    // Still paused at +2.5s; ready to resume at +3.0s.
    assert!(matches!(
        tracker.poll(4_000),
        YieldState::PausedByUser { .. }
    ));
    assert!(matches!(
        tracker.poll(4_500),
        YieldState::ReadyToResume { .. }
    ));
    assert!(tracker.acknowledge_resume());
    assert!(tracker.can_execute());
}

#[test]
fn cv_settle_detects_motion_then_settle_and_patch_verifier_blocks_popups() {
    let dark = vec![20u8; 192 * 108 * 4];
    let bright = vec![220u8; 192 * 108 * 4];

    let sig_a = compute_96x54_signature(&dark, 192, 108).unwrap();
    let sig_b = compute_96x54_signature(&bright, 192, 108).unwrap();

    let mut watcher = CvSettleWatcher::new(2, 0.045);
    assert_eq!(watcher.observe(sig_a.clone()), SettlePhase::WaitingMotion);
    assert_eq!(watcher.observe(sig_b.clone()), SettlePhase::InMotion);
    assert_eq!(watcher.observe(sig_b.clone()), SettlePhase::InMotion);
    assert_eq!(watcher.observe(sig_b), SettlePhase::Settled);

    // Pre-click patch check rejects foreground change or sudden popup over button.
    let base = vec![100u8; 32 * 32];
    let popup = vec![240u8; 32 * 32];
    assert!(verify_pre_click_patch(42, 42, &base, &base, 0.08).matched);
    assert!(!verify_pre_click_patch(42, 99, &base, &base, 0.08).matched);
    let drifted = verify_pre_click_patch(42, 42, &base, &popup, 0.08);
    assert!(!drifted.matched);
    assert_eq!(drifted.reason, "target_patch_changed");
}

#[test]
fn ram_replay_ring_retains_20s_in_memory_evicts_expired_and_skips_protected_surfaces() {
    let mut ring = RamReplayRing::new(20_000, 16 * 1024);
    assert!(ring
        .record_patch(
            1_000,
            10,
            10,
            200,
            60,
            "Password Vault",
            "secret",
            vec![1u8; 64],
            true
        )
        .is_none());
    assert!(ring.is_empty());

    assert!(ring
        .record_patch(
            1_000,
            20,
            20,
            240,
            80,
            "Browser",
            "Download finished",
            vec![2u8; 64],
            false
        )
        .is_some());
    assert_eq!(ring.query_since(0, 10_000).len(), 1);
    // Past 20s TTL -> evicted cleanly.
    assert_eq!(ring.query_since(0, 22_000).len(), 0);
    assert!(ring.is_empty());
}

#[test]
fn native_helper_binary_self_check_and_live_broker_stdio_roundtrip() {
    let bin = env!("CARGO_BIN_EXE_lcode-cua-native");
    let out = Command::new(bin).arg("--self-check").output().unwrap();
    assert!(out.status.success());
    let report: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["protocol"], "lcode-cua-native/v2");
    assert_eq!(report["offlineReady"], true);
    assert_eq!(report["ramOnlyReplay"], true);
    assert_eq!(
        report["features"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item == "liveHumanYield"),
        cfg!(windows)
    );

    let mut child = Command::new(bin)
        .arg("--broker-stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());

    stdin
        .write_all(
            br#"{"id":1,"method":"report_human_input","params":{"kind":"mouseClick","extraInfo":0,"nowMs":1000}}
"#,
        )
        .unwrap();
    stdin.flush().unwrap();
    let mut line = String::new();
    stdout.read_line(&mut line).unwrap();
    let resp: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(resp["ok"], true);
    assert_eq!(resp["result"]["canExecute"], false);

    drop(stdin);
    let _ = child.wait();
}
