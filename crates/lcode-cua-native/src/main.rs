use std::io::{self, BufRead, Write};
use std::process::ExitCode;

use lcode_cua_native::cv_settle::verify_pre_click_patch;
use lcode_cua_native::human_yield::{HumanInputKind, HumanYieldTracker};
use lcode_cua_native::pointer_lease::LeaseMouseButton;
use lcode_cua_native::replay_ring::RamReplayRing;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrokerRequest {
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrokerResponse {
    id: Value,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn self_check_report() -> Value {
    json!({
        "name": "lcode-cua-native",
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": "lcode-cua-native/v2",
        "offlineReady": true,
        "ramOnlyReplay": true,
        "features": [
            "pointerLease",
            "humanYield",
            "preClickPatchVerify",
            "cvSettle",
            "ramReplay20s"
        ]
    })
}

fn handle_request(
    req: BrokerRequest,
    yield_tracker: &mut HumanYieldTracker,
    replay_ring: &mut RamReplayRing,
) -> BrokerResponse {
    let ok = |result: Value| BrokerResponse {
        id: req.id.clone(),
        ok: true,
        result: Some(result),
        error: None,
    };
    let err = |msg: String| BrokerResponse {
        id: req.id.clone(),
        ok: false,
        result: None,
        error: Some(msg),
    };

    match req.method.as_str() {
        "broker_info" => ok(self_check_report()),
        "check_yield_state" => {
            let now_ms = req.params.get("nowMs").and_then(Value::as_u64).unwrap_or(0);
            let state = yield_tracker.poll(now_ms);
            ok(json!({ "yieldState": state, "canExecute": yield_tracker.can_execute() }))
        }
        "report_human_input" => {
            let now_ms = req.params.get("nowMs").and_then(Value::as_u64).unwrap_or(0);
            let extra = req
                .params
                .get("extraInfo")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let kind = match req.params.get("kind").and_then(Value::as_str) {
                Some("keyPress") => HumanInputKind::KeyPress,
                Some("mouseMove") => HumanInputKind::MouseMove {
                    dx: req.params.get("dx").and_then(Value::as_i64).unwrap_or(0) as i32,
                    dy: req.params.get("dy").and_then(Value::as_i64).unwrap_or(0) as i32,
                },
                _ => HumanInputKind::MouseClick,
            };
            let state = yield_tracker.observe_input(kind, extra, now_ms);
            ok(json!({ "yieldState": state, "canExecute": yield_tracker.can_execute() }))
        }
        "acknowledge_resume" => {
            let resumed = yield_tracker.acknowledge_resume();
            ok(json!({ "resumed": resumed, "yieldState": yield_tracker.state() }))
        }
        "verify_patch" => {
            let expected_win = req
                .params
                .get("expectedWindowId")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let live_win = req
                .params
                .get("liveWindowId")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let max_diff = req
                .params
                .get("maxMeanAbsDiff")
                .and_then(Value::as_f64)
                .unwrap_or(0.08) as f32;
            let base: Vec<u8> = req
                .params
                .get("baselineLuma")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_u64().map(|n| n.min(255) as u8))
                        .collect()
                })
                .unwrap_or_default();
            let live: Vec<u8> = req
                .params
                .get("liveLuma")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_u64().map(|n| n.min(255) as u8))
                        .collect()
                })
                .unwrap_or_default();
            let res = verify_pre_click_patch(expected_win, live_win, &base, &live, max_diff);
            ok(serde_json::to_value(res).unwrap_or_else(|_| json!({ "matched": false })))
        }
        "record_replay_patch" => {
            let now_ms = req.params.get("nowMs").and_then(Value::as_u64).unwrap_or(0);
            let x = req.params.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
            let y = req.params.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
            let width = req.params.get("width").and_then(Value::as_u64).unwrap_or(1) as u32;
            let height = req.params.get("height").and_then(Value::as_u64).unwrap_or(1) as u32;
            let title = req
                .params
                .get("windowTitle")
                .and_then(Value::as_str)
                .unwrap_or("");
            let summary = req
                .params
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("");
            let protected = req
                .params
                .get("protectedSurface")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let seq = replay_ring.record_patch(
                now_ms,
                x,
                y,
                width,
                height,
                title,
                summary,
                vec![0u8; 64],
                protected,
            );
            ok(json!({ "recorded": seq.is_some(), "seq": seq, "entries": replay_ring.len() }))
        }
        "query_recent_changes" => {
            let since_ms = req.params.get("sinceMs").and_then(Value::as_u64).unwrap_or(0);
            let now_ms = req.params.get("nowMs").and_then(Value::as_u64).unwrap_or(0);
            let items = replay_ring.query_since(since_ms, now_ms);
            ok(json!({ "entries": items }))
        }
        "pointer_lease_click" => {
            if !yield_tracker.can_execute() {
                return err("paused_by_user".into());
            }
            let x = req.params.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
            let y = req.params.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
            let button = match req.params.get("button").and_then(Value::as_str) {
                Some("right") => LeaseMouseButton::Right,
                Some("middle") => LeaseMouseButton::Middle,
                _ => LeaseMouseButton::Left,
            };
            let count = req
                .params
                .get("clickCount")
                .and_then(Value::as_u64)
                .unwrap_or(1) as u8;
            #[cfg(windows)]
            {
                match lcode_cua_native::pointer_lease::execute_pointer_lease_click(
                    lcode_cua_native::pointer_lease::ScreenPoint { x, y },
                    button,
                    count,
                ) {
                    Ok(outcome) => ok(serde_json::to_value(outcome).unwrap_or_default()),
                    Err(e) => err(e),
                }
            }
            #[cfg(not(windows))]
            {
                let _ = (x, y, button, count);
                err("pointer_lease_windows_only".into())
            }
        }
        other => err(format!("unknown_method:{other}")),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--self-check") {
        println!("{}", self_check_report());
        return ExitCode::SUCCESS;
    }
    if !args.iter().any(|a| a == "--broker-stdio") {
        eprintln!("lcode-cua-native requires --self-check or --broker-stdio");
        return ExitCode::from(2);
    }

    let mut yield_tracker = HumanYieldTracker::default();
    let mut replay_ring = RamReplayRing::default();
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        if raw.trim().is_empty() {
            continue;
        }
        let resp = match serde_json::from_str::<BrokerRequest>(&raw) {
            Ok(req) => handle_request(req, &mut yield_tracker, &mut replay_ring),
            Err(e) => BrokerResponse {
                id: Value::Null,
                ok: false,
                result: None,
                error: Some(format!("invalid_json:{e}")),
            },
        };
        if let Ok(encoded) = serde_json::to_string(&resp) {
            if writeln!(stdout, "{encoded}").is_err() || stdout.flush().is_err() {
                break;
            }
        }
    }
    ExitCode::SUCCESS
}
