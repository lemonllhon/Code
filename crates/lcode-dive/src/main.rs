use std::io::{self, BufRead, Write};
use std::process::ExitCode;

use lcode_dive::notch_ui::{NotchDetail, NotchPlacement};
use lcode_dive::protocol::{
    parse_assistant_to_host_line, parse_host_to_assistant_line, AssistantToHostMessage,
    BridgeErrorCode, BRIDGE_PROTOCOL, BRIDGE_VERSION, MAX_CONTROL_FRAME_BYTES,
};
use lcode_dive::state::MinimalShellState;
use lcode_dive::window::{run_native_window_bridge, WindowLaunchConfig};

fn write_line(stdout: &mut impl Write, msg: &AssistantToHostMessage) -> io::Result<()> {
    let serialized = serde_json::to_string(msg)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    stdout.write_all(serialized.as_bytes())?;
    stdout.write_all(b"\n")?;
    stdout.flush()
}

fn read_bounded_line(reader: &mut impl BufRead, buf: &mut Vec<u8>) -> io::Result<Option<bool>> {
    buf.clear();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(if buf.is_empty() && !oversized {
                None
            } else {
                Some(oversized)
            });
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if !oversized && buf.len() + pos <= MAX_CONTROL_FRAME_BYTES + 1 {
                buf.extend_from_slice(&available[..pos]);
            } else {
                oversized = true;
            }
            reader.consume(pos + 1);
            return Ok(Some(oversized));
        }
        let len = available.len();
        if !oversized && buf.len() + len <= MAX_CONTROL_FRAME_BYTES + 1 {
            buf.extend_from_slice(available);
        } else {
            oversized = true;
            buf.clear();
        }
        reader.consume(len);
    }
}

fn flush_outbound(state: &mut MinimalShellState, stdout: &mut impl Write) -> io::Result<()> {
    while let Some(msg) = state.drain_next_outbound() {
        write_line(stdout, &msg)?;
    }
    Ok(())
}

fn run_bridge_stdio(nonce: String, overlay_only: bool) -> io::Result<ExitCode> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut writer = stdout.lock();
    let mut state = MinimalShellState::new();
    if overlay_only {
        state.capabilities.clear();
    }
    #[cfg(windows)]
    let mut renderer = None;

    let hello = state.build_hello(std::process::id(), nonce);
    write_line(&mut writer, &hello)?;

    let mut scripted: Vec<AssistantToHostMessage> =
        if !overlay_only && std::env::var("LCODE_DIVE_TEST_MODE").ok().as_deref() == Some("1") {
            std::env::var("LCODE_DIVE_TEST_ACTIONS")
                .ok()
                .and_then(|raw| serde_json::from_str::<Vec<serde_json::Value>>(&raw).ok())
                .map(|items| {
                    items
                        .into_iter()
                        .filter_map(|v| {
                            serde_json::to_string(&v)
                                .ok()
                                .and_then(|line| parse_assistant_to_host_line(&line).ok())
                        })
                        .collect()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };

    let mut line_buf = Vec::with_capacity(4096);
    while let Some(oversized) = read_bounded_line(&mut reader, &mut line_buf)? {
        if oversized {
            let err = AssistantToHostMessage::Error {
                request_id: None,
                code: BridgeErrorCode::FrameTooLarge,
                message: "Host frame exceeded 64 KiB limit".to_string(),
            };
            write_line(&mut writer, &err)?;
            continue;
        }
        if line_buf.last() == Some(&b'\r') {
            line_buf.pop();
        }
        let Ok(raw_line) = std::str::from_utf8(&line_buf) else {
            let err = AssistantToHostMessage::Error {
                request_id: None,
                code: BridgeErrorCode::InvalidFrame,
                message: "Host frame is not valid UTF-8".to_string(),
            };
            write_line(&mut writer, &err)?;
            continue;
        };
        if raw_line.is_empty() {
            continue;
        }
        match parse_host_to_assistant_line(raw_line) {
            Ok(msg) => {
                if overlay_only {
                    use lcode_dive::protocol::HostToAssistantMessage::*;
                    match &msg {
                        HelloAck {
                            accepted: true,
                            capabilities,
                            binding: Some(binding),
                            ..
                        } if !state.handshake_accepted
                            && capabilities.is_empty()
                            && !binding.mode_capabilities.ask
                            && !binding.mode_capabilities.look
                            && !binding.mode_capabilities.act => {}
                        OverlayEvent { .. } | Shutdown { .. } => {}
                        _ => return Ok(ExitCode::FAILURE),
                    }
                }
                let was_handshaked = state.handshake_accepted;
                match state.handle_host_message(msg) {
                    Ok(should_exit) => {
                        if !was_handshaked && state.handshake_accepted && !scripted.is_empty() {
                            for action in scripted.drain(..) {
                                let _ = state.enqueue_outbound(action);
                            }
                        }
                        flush_outbound(&mut state, &mut writer)?;
                        if should_exit {
                            return Ok(ExitCode::SUCCESS);
                        }
                        #[cfg(windows)]
                        if overlay_only {
                            use lcode_dive::overlay::win_overlay::spawn_passive_overlay;
                            while let Some(event) = state.pending_overlay_events.pop_front() {
                                if renderer.is_none() {
                                    renderer = Some(spawn_passive_overlay()?);
                                }
                                if let Some(tx) = renderer.as_ref() {
                                    if tx.send(event).is_err() {
                                        return Ok(ExitCode::FAILURE);
                                    }
                                }
                            }
                        }
                    }
                    Err(code) => {
                        let err = AssistantToHostMessage::Error {
                            request_id: None,
                            code,
                            message: "Rejected host frame by bridge state machine".to_string(),
                        };
                        write_line(&mut writer, &err)?;
                    }
                }
            }
            Err(err) => {
                let reply = AssistantToHostMessage::Error {
                    request_id: None,
                    code: err.code,
                    message: err.message,
                };
                write_line(&mut writer, &reply)?;
            }
        }
    }

    state.on_disconnect();
    Ok(ExitCode::SUCCESS)
}

enum LaunchMode {
    SelfCheck,
    BridgeStdio {
        nonce: String,
        window: bool,
        overlay_only: bool,
        placement: NotchPlacement,
        always_on_top: bool,
        detail: NotchDetail,
        initial_pos: Option<(i32, i32)>,
    },
}

fn parse_args(args: &[String]) -> Option<LaunchMode> {
    if args.len() == 1 && args[0] == "--self-check" {
        return Some(LaunchMode::SelfCheck);
    }
    if args.first().map(String::as_str) != Some("--bridge-stdio") {
        return None;
    }
    let mut nonce = format!("dive-{}", std::process::id());
    let mut window = false;
    let mut overlay_only = false;
    let mut placement = NotchPlacement::Top;
    let mut always_on_top = true;
    let mut detail = NotchDetail::Compact;
    let mut initial_x: Option<i32> = None;
    let mut initial_y: Option<i32> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--window" => {
                window = true;
                i += 1;
            }
            "--overlay-only" if cfg!(windows) && !overlay_only => {
                overlay_only = true;
                i += 1;
            }
            "--nonce" => {
                let val = args.get(i + 1)?.trim();
                if val.is_empty() {
                    return None;
                }
                nonce = val.to_string();
                i += 2;
            }
            "--placement" => {
                placement = NotchPlacement::parse(args.get(i + 1)?.as_str())?;
                i += 2;
            }
            "--always-on-top" => {
                always_on_top = match args.get(i + 1)?.as_str() {
                    "true" => true,
                    "false" => false,
                    _ => return None,
                };
                i += 2;
            }
            "--detail" => {
                detail = NotchDetail::parse(args.get(i + 1)?.as_str())?;
                i += 2;
            }
            "--x" => {
                let parsed: i32 = args.get(i + 1)?.parse().ok()?;
                if !(-32_768..=32_768).contains(&parsed) {
                    return None;
                }
                initial_x = Some(parsed);
                i += 2;
            }
            "--y" => {
                let parsed: i32 = args.get(i + 1)?.parse().ok()?;
                if !(-32_768..=32_768).contains(&parsed) {
                    return None;
                }
                initial_y = Some(parsed);
                i += 2;
            }
            _ => return None,
        }
    }
    if overlay_only && window {
        return None;
    }
    let initial_pos = match (initial_x, initial_y) {
        (Some(x), Some(y)) => Some((x, y)),
        (None, None) => None,
        _ => return None,
    };
    Some(LaunchMode::BridgeStdio {
        nonce,
        window,
        overlay_only,
        placement,
        always_on_top,
        detail,
        initial_pos,
    })
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match parse_args(&args) {
        Some(LaunchMode::SelfCheck) => {
            let report = serde_json::json!({
                "product": "lcode-dive",
                "version": env!("CARGO_PKG_VERSION"),
                "protocol": BRIDGE_PROTOCOL,
                "protocolVersion": BRIDGE_VERSION,
                "hasExecutor": false,
                "hasProviders": false,
                "hasNativeInput": false,
                "hasUpdater": false,
                "offlineReady": true,
                "platform": std::env::consts::OS,
                "arch": std::env::consts::ARCH,
                "nativeWindowSupported": cfg!(windows),
                "capabilities": ["draft", "progress", "voiceCapture", "takeover", "pointerReadOnly"]
            });
            println!("{report}");
            ExitCode::SUCCESS
        }
        Some(LaunchMode::BridgeStdio {
            nonce,
            window,
            overlay_only,
            placement,
            always_on_top,
            detail,
            initial_pos,
        }) => {
            let res = if window {
                run_native_window_bridge(WindowLaunchConfig {
                    nonce,
                    placement,
                    always_on_top,
                    detail,
                    initial_pos,
                })
            } else {
                run_bridge_stdio(nonce, overlay_only)
            };
            match res {
                Ok(code) => code,
                Err(_) => ExitCode::FAILURE,
            }
        }
        None => {
            eprintln!(
                "{}",
                serde_json::json!({
                    "code": "unsupported_argument",
                    "message": "lcode-dive only supports --self-check and --bridge-stdio"
                })
            );
            ExitCode::from(2)
        }
    }
}
