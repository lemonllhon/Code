use super::*;

// 只绑定本线程窗口的鼠标捕获，不引入键鼠模拟、全局监听或额外执行器。
#[link(name = "user32")]
unsafe extern "system" {
    fn SetCapture(hwnd: HWND) -> HWND;
    fn GetCapture() -> HWND;
    fn ReleaseCapture() -> i32;
}

type Position = (i32, i32);

pub(super) fn client_point(lparam: LPARAM) -> Position {
    // 捕获后指针可以位于客户区左上方，两个坐标都必须按有符号值解析。
    (lparam.0 as i16 as i32, (lparam.0 >> 16) as i16 as i32)
}

pub(super) struct Press {
    hit: NotchHit,
    start: Position,
    origin: Position,
    threshold: u32,
    moved: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum End {
    None,
    Expand,
    Commit(Position),
}

impl Press {
    pub(super) fn start(
        hit: NotchHit,
        start: Position,
        origin: Position,
        scale: f32,
    ) -> Option<Self> {
        matches!(hit, NotchHit::IslandBody | NotchHit::DragBar).then_some(Self {
            hit,
            start,
            origin,
            threshold: (4. * scale).round() as u32,
            moved: false,
        })
    }

    fn update(&mut self, cursor: Position) -> Option<Position> {
        let dx = cursor.0 - self.start.0;
        let dy = cursor.1 - self.start.1;
        // 一旦越过阈值就锁定为拖动，回到起点或悬停布局切换时不能再解释成点击。
        self.moved |= dx.unsigned_abs().max(dy.unsigned_abs()) >= self.threshold;
        self.moved
            .then_some((self.origin.0 + dx, self.origin.1 + dy))
    }

    fn finish(mut self, cursor: Position) -> End {
        if let Some(pos) = self.update(cursor) {
            End::Commit(pos)
        } else if self.hit == NotchHit::IslandBody {
            End::Expand
        } else {
            End::None
        }
    }
}

fn finish(gesture: &mut Option<Press>, cursor: Option<Position>) -> End {
    match (gesture.take(), cursor) {
        (Some(press), Some(cursor)) => press.finish(cursor),
        _ => End::None,
    }
}

pub(super) fn capture(hwnd: HWND) {
    unsafe {
        SetCapture(hwnd);
        if GetCapture() != hwnd {
            end(hwnd, None);
        }
    }
}

fn move_window(hwnd: HWND, rt: &mut WindowRuntime, cursor: Position, pos: Position) {
    let Some(frame) = rt.last_frame.as_ref() else {
        return;
    };
    let area = work_area_for_point(cursor.0, cursor.1);
    let (x, y) = floating_origin(rt, area, frame, pos);
    rt.placement = NotchPlacement::Floating;
    if rt.pos == (x, y) {
        return;
    }
    let order = if rt.always_on_top {
        HWND_TOPMOST
    } else {
        HWND_NOTOPMOST
    };
    let moved = unsafe { SetWindowPos(hwnd, Some(order), x, y, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE) };
    if moved.is_ok() {
        rt.pos = (x, y);
        if let Some(frame) = rt.last_frame.take() {
            sync_native_input(rt, &frame, x, y, false);
            rt.last_frame = Some(frame);
        }
    }
}

pub(super) fn follow(hwnd: HWND, rt: &mut WindowRuntime, cursor: Position) {
    if let Some(pos) = rt.press.as_mut().and_then(|p| p.update(cursor)) {
        move_window(hwnd, rt, cursor, pos);
    }
}

pub(super) fn end(hwnd: HWND, client: Option<Position>) {
    let captured = unsafe { GetCapture() == hwnd };
    let (outcome, cursor) = {
        let Ok(mut guard) = runtime_slot().lock() else {
            return;
        };
        let Some(rt) = guard.as_mut() else {
            return;
        };
        if rt.press.is_none() {
            return;
        }
        let cursor = client
            .filter(|_| captured)
            .map(|(x, y)| (rt.pos.0 + x, rt.pos.1 + y));
        (finish(&mut rt.press, cursor), cursor)
    };
    // ReleaseCapture 会同步重入 WM_CAPTURECHANGED。先取走手势并退出运行时锁，防止死锁和二次提交。
    if captured {
        unsafe {
            ReleaseCapture();
        }
    }
    let Ok(mut guard) = runtime_slot().lock() else {
        return;
    };
    let Some(rt) = guard.as_mut() else {
        return;
    };
    match (outcome, cursor) {
        (End::Expand, _) => {
            rt.state.model_picker_open = false;
            rt.mode = IslandMode::Expanded;
        }
        (End::Commit(pos), Some(cursor)) => {
            move_window(hwnd, rt, cursor, pos);
            if let Some(frame) = rt.last_frame.as_ref() {
                let width = frame.width.max(160) as u32;
                let height = frame.height.max(32) as u32;
                if rt
                    .state
                    .queue_bounds_committed(rt.pos.0, rt.pos.1, width, height)
                    .is_ok()
                {
                    flush_to_stdout(rt);
                }
            }
        }
        _ => {}
    }
    ensure_anim_timer(hwnd, rt);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_click_opens_only_the_body_not_the_header_or_controls() {
        for (scale, jitter) in [(1., 3), (1.5, 5), (2.5, 9)] {
            let start = (-400, 250);
            let up = (-400 + jitter, 250 - jitter);
            let press = |hit| Press::start(hit, start, (-435, 225), scale);
            assert_eq!(press(NotchHit::IslandBody).unwrap().finish(up), End::Expand);
            assert_eq!(press(NotchHit::DragBar).unwrap().finish(up), End::None);
            for button in [
                NotchHit::Mic,
                NotchHit::Stop,
                NotchHit::Takeover,
                NotchHit::ApproveOnce,
                NotchHit::DenyApproval,
                NotchHit::ToggleExpand,
                NotchHit::SelectModelItem(0),
            ] {
                assert!(press(button).is_none());
            }
        }
    }

    #[test]
    fn drag_stays_a_drag_after_returning_to_start_and_counts_final_motion() {
        assert_eq!(client_point(LPARAM(0xffdb_ffea_u32 as isize)), (-22, -37));
        let press = || Press::start(NotchHit::IslandBody, (35, 25), (0, 0), 1.).unwrap();
        let mut held = press();
        assert_eq!(held.update((36, 26)), None);
        assert_eq!(held.update((-1100, 250)), Some((-1135, 225)));
        assert_eq!(held.finish((35, 25)), End::Commit((0, 0)));
        assert_eq!(press().finish((-810, 200)), End::Commit((-845, 175)));
    }

    #[test]
    fn lost_capture_discards_the_press_and_repeated_releases_do_nothing() {
        let mut gesture = Press::start(NotchHit::IslandBody, (40, 40), (0, 0), 1.);
        assert_eq!(finish(&mut gesture, None), End::None);
        assert_eq!(finish(&mut gesture, Some((40, 40))), End::None);
        gesture = Press::start(NotchHit::DragBar, (300, 200), (180, 180), 2.);
        assert_eq!(
            finish(&mut gesture, Some((358, 500))),
            End::Commit((238, 480))
        );
        assert_eq!(finish(&mut gesture, Some((378, 521))), End::None);
    }
}
