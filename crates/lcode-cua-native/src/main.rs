use std::io::{self, BufRead, Write};
use std::process::ExitCode;

use lcode_cua_native::cv_settle::verify_pre_click_patch;
use lcode_cua_native::human_yield::{HumanInputKind, HumanYieldTracker};
use lcode_cua_native::replay_ring::RamReplayRing;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[cfg(windows)]
mod lease_watch;

#[derive(Default)]
struct LeaseState {
    #[cfg(windows)]
    active: Option<lease_watch::ActiveLease>,
    #[cfg(windows)]
    awaiting_idle: bool,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn write_frame(value: &impl Serialize) -> io::Result<()> {
    // 人手介入通知与 RPC 响应来自不同线程，必须整帧写入且不跨越 stdin 等待持锁。
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, value)?;
    writeln!(stdout)?;
    stdout.flush()
}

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
    let mut features = vec![
        "pointerLease",
        "humanYield",
        "preClickPatchVerify",
        "cvSettle",
        "ramReplay20s",
    ];
    if cfg!(windows) {
        features.push("liveHumanYield");
    }
    json!({
        "name": "lcode-cua-native",
        "version": env!("CARGO_PKG_VERSION"),
        "architecture": std::env::consts::ARCH,
        "protocol": "lcode-cua-native/v2",
        "offlineReady": true,
        "ramOnlyReplay": true,
        "features": features
    })
}

fn handle_request(
    req: BrokerRequest,
    yield_tracker: &mut HumanYieldTracker,
    replay_ring: &mut RamReplayRing,
    leases: &mut LeaseState,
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

    #[cfg(not(windows))]
    let _ = leases;
    match req.method.as_str() {
        "broker_info" => ok(self_check_report()),
        "check_yield_state" => {
            let now_ms = req
                .params
                .get("nowMs")
                .and_then(Value::as_u64)
                .unwrap_or_else(now_ms);
            let state = yield_tracker.poll(now_ms);
            ok(json!({ "yieldState": state, "canExecute": yield_tracker.can_execute() }))
        }
        "report_human_input" => {
            let now_ms = req
                .params
                .get("nowMs")
                .and_then(Value::as_u64)
                .unwrap_or_else(now_ms);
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
            #[cfg(windows)]
            if !yield_tracker.can_execute() {
                if let Some(lease) = &leases.active {
                    lease.report_intervention();
                }
            }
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
            let now_ms = req
                .params
                .get("nowMs")
                .and_then(Value::as_u64)
                .unwrap_or_else(now_ms);
            let x = req.params.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
            let y = req.params.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
            let width = req.params.get("width").and_then(Value::as_u64).unwrap_or(1) as u32;
            let height = req
                .params
                .get("height")
                .and_then(Value::as_u64)
                .unwrap_or(1) as u32;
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
            let since_ms = req
                .params
                .get("sinceMs")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let now_ms = req
                .params
                .get("nowMs")
                .and_then(Value::as_u64)
                .unwrap_or_else(now_ms);
            let items = replay_ring.query_since(since_ms, now_ms);
            ok(json!({ "entries": items }))
        }
        #[cfg(windows)]
        "begin_pointer_lease" => {
            let Some(id) = req
                .params
                .get("leaseId")
                .and_then(Value::as_u64)
                .filter(|id| *id > 0)
            else {
                return err("invalid_lease_id".into());
            };
            if leases.active.is_some() {
                return err("pointer_lease_busy".into());
            }
            if leases.awaiting_idle {
                if !lease_watch::idle_after_yield() {
                    return err("paused_by_user".into());
                }
                yield_tracker.poll(now_ms());
                yield_tracker.acknowledge_resume();
                leases.awaiting_idle = !yield_tracker.can_execute();
            }
            if !yield_tracker.can_execute() {
                return err("paused_by_user".into());
            }
            match lease_watch::ActiveLease::begin(id) {
                Ok((lease, outcome)) => {
                    if outcome.yielded_to_human {
                        yield_tracker.pause(now_ms());
                        leases.awaiting_idle = true;
                    } else {
                        leases.active = Some(lease);
                    }
                    ok(json!(outcome))
                }
                Err(e) => err(e),
            }
        }
        #[cfg(windows)]
        "end_pointer_lease" => {
            let Ok(mut command) = serde_json::from_value::<lease_watch::Finish>(req.params.clone())
            else {
                return err("invalid_lease_end".into());
            };
            // 恢复位置来自对应租约的私有快照。不接受跨代、重复或自带任意归位坐标的请求。
            if leases.active.as_ref().map(|l| l.id) != Some(command.lease_id) {
                return err("stale_pointer_lease".into());
            }
            let Some(lease) = leases.active.take() else {
                return err("stale_pointer_lease".into());
            };
            command.restore &= yield_tracker.can_execute();
            match lease.end(command) {
                Ok(mut outcome) => {
                    if outcome.yielded_to_human {
                        yield_tracker.pause(now_ms());
                        leases.awaiting_idle = true;
                    }
                    outcome.yielded_to_human |= !yield_tracker.can_execute();
                    ok(json!(outcome))
                }
                Err(e) => err(e),
            }
        }
        #[cfg(not(windows))]
        "begin_pointer_lease" | "end_pointer_lease" => err("pointer_lease_windows_only".into()),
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
    let mut leases = LeaseState::default();
    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        if raw.trim().is_empty() {
            continue;
        }
        let resp = match serde_json::from_str::<BrokerRequest>(&raw) {
            Ok(req) => handle_request(req, &mut yield_tracker, &mut replay_ring, &mut leases),
            Err(e) => BrokerResponse {
                id: Value::Null,
                ok: false,
                result: None,
                error: Some(format!("invalid_json:{e}")),
            },
        };
        if write_frame(&resp).is_err() {
            break;
        }
    }
    ExitCode::SUCCESS
}
