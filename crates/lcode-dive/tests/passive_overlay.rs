use lcode_dive::overlay::OverlayState;
use lcode_dive::protocol::{parse_host_to_assistant_line, OverlayEventPayload};
use lcode_dive::state::MinimalShellState;

const ACK: &str = r#"{"type":"host.helloAck","protocol":"lcode-dive-bridge","protocolVersion":1,"accepted":true,"capabilities":[],"binding":{"bindingId":"overlay","bindingGeneration":1,"modeCapabilities":{"ask":false,"look":false,"act":false}}}"#;
const CLICK: &str = r#"{"type":"host.overlayEvent","bindingId":"overlay","bindingGeneration":1,"seq":1,"event":{"kind":"clickRipple","x":-1,"y":479,"label":"点击"}}"#;

#[test]
#[cfg(windows)]
fn passive_process_only_accepts_read_only_binding_and_exits_on_eof() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let bin = env!("CARGO_BIN_EXE_lcode-dive");
    let args = [
        "--bridge-stdio",
        "--nonce",
        "overlay-nonce",
        "--overlay-only",
    ];
    let mut child = Command::new(bin)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // 仅发送旧绑定，独立子进程不触发真实桌面显示。
    let mut stdin = child.stdin.take().unwrap();
    writeln!(stdin, "{ACK}").unwrap();
    writeln!(stdin, "{}", CLICK.replace("overlay\",", "stale\",")).unwrap();
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let hello: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(hello["nonce"], "overlay-nonce");
    assert_eq!(hello["capabilities"], serde_json::json!([]));
    assert!(!Command::new(bin)
        .args(args)
        .arg("--window")
        .output()
        .unwrap()
        .status
        .success());
}

#[test]
fn cursor_body_remains_visible_at_each_desktop_corner() {
    for (x, y) in [(-200, 0), (-200, 199), (-1, 0), (-1, 199)] {
        let mut overlay = OverlayState::new();
        overlay.apply_event(
            OverlayEventPayload::CursorMove {
                x,
                y,
                label: None,
                duration_ms: None,
            },
            0,
        );
        let frame = overlay.render(-200, 0, 200, 200, 1.5, 100);
        let blue_pixels = frame
            .pixmap
            .pixels()
            .iter()
            .filter(|p| p.alpha() > 200 && p.blue() > p.red().saturating_add(70))
            .count();
        assert!(blue_pixels > 100, "cursor clipped at {x}, {y}");
    }
}

#[test]
fn action_badge_has_room_for_the_full_chinese_label() {
    let mut overlay = OverlayState::new();
    overlay.apply_event(
        OverlayEventPayload::CursorMove {
            x: 399,
            y: 239,
            label: Some("输入文字".into()),
            duration_ms: None,
        },
        0,
    );
    for scale in [1.0, 1.5, 2.0] {
        let frame = overlay.render(0, 0, 400, 240, scale, 100);
        let badge = &frame.texts[0];
        assert!(badge.rect.w >= 4.0 * badge.font_px);
        assert!(badge.rect.x + badge.rect.w <= 400.0);
        assert!(badge.rect.y + badge.rect.h <= 240.0);
    }
}

#[test]
fn control_highlight_does_not_redraw_the_entire_desktop() {
    let mut overlay = OverlayState::new();
    overlay.apply_event(
        OverlayEventPayload::ClickRipple {
            x: -400,
            y: 200,
            button: None,
            label: Some("点击".into()),
        },
        0,
    );
    overlay.apply_event(
        OverlayEventPayload::HighlightBox {
            id: "cua-active-target".into(),
            x: -450,
            y: 170,
            width: 100,
            height: 60,
            label: Some("点击".into()),
            style: lcode_dive::protocol::OverlayBoxStyle::Focus,
            ttl_ms: Some(1200),
        },
        0,
    );
    let (x, y, w, h) = overlay.paint_bounds((-3840, 0, 7680, 2160), 1.5);
    assert!(x < -450 && x + w > -350 && y < 170 && y + h > 230);
    assert!(w < 1100 && h < 300);
    assert_eq!(overlay.render(x, y, w, h, 1.5, 100).texts.len(), 2);
    assert!(overlay.tick(0.016, 1300));
    assert!(!overlay.tick(0.016, 2500));
}

#[test]
fn stale_sequences_are_dropped_and_badges_fit_at_negative_screen_edges() {
    let mut state = MinimalShellState::new();
    for input in [ACK, CLICK, CLICK] {
        state
            .handle_host_message(parse_host_to_assistant_line(input).unwrap())
            .unwrap();
    }
    assert_eq!(state.pending_overlay_events.len(), 1);
    let mut overlay = OverlayState::new();
    overlay.apply_event(state.pending_overlay_events.pop_front().unwrap(), 0);
    let frame = overlay.render(-640, 0, 640, 480, 1.5, 100);
    let badge = &frame.texts[0];
    assert_eq!(badge.text, "点击");
    assert!(badge.rect.x + badge.rect.w <= 640.0);
    assert!(badge.rect.y + badge.rect.h <= 480.0);
    overlay.apply_event(OverlayEventPayload::Clear { id: None }, 110);
    assert!(overlay.is_empty());
}
