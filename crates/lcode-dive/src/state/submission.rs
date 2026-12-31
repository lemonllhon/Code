use super::*;

// Rust 只保留尚未写入桥接通道的最新消息。首次建会话与后续抢占均由 Main 仲裁。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct SubmissionFlow {
    displaced_request: Option<String>,
    previous_execution: Option<String>,
    previous_turn: Option<String>,
    unprojected_predecessor: bool,
    observed_replacement: bool,
    interrupted: bool,
}

impl MinimalShellState {
    fn remove_unsent_submit(&mut self) {
        let before = self.outbound_normal.len();
        self.outbound_normal
            .retain(|msg| !matches!(msg, AssistantToHostMessage::Submit { .. }));
        if before != self.outbound_normal.len() {
            // 若停止恰好赶在新指令出队之前，仍需精确撤回已经发出的上一条。
            self.pending_submit_request_id = self.submission.displaced_request.take();
            self.submitted_draft_version = None;
        }
    }

    pub(super) fn discard_unsent_input(&mut self) {
        self.pending_voice_text = None;
        self.pending_auto_submit = false;
        self.submission.interrupted = false;
        self.remove_unsent_submit();
    }

    pub(super) fn reset_submission_flow(&mut self) {
        if self.pending_submit_request_id.is_some() {
            self.last_submit_status = Some(SubmitAckStatus::Unknown);
        }
        self.discard_unsent_input();
        self.pending_submit_request_id = None;
        self.last_status_notice = None;
        self.submission = SubmissionFlow::default();
        self.submitted_draft_version = None;
    }

    pub(super) fn stage_submission(&mut self, msg: AssistantToHostMessage, draft: Option<u64>) {
        let AssistantToHostMessage::Submit { request_id, .. } = &msg else {
            unreachable!()
        };
        self.discard_unsent_input();
        self.last_status_notice = None;
        self.submission.displaced_request =
            self.pending_submit_request_id.replace(request_id.clone());
        self.submission.previous_execution = self.active_foreground_execution_id.clone();
        self.submission.previous_turn = self.cua_turn.as_ref().map(|t| t.turn_id.clone());
        self.submission.unprojected_predecessor = self.submission.previous_execution.is_none()
            && (self.submission.displaced_request.is_some()
                || self.accepted_submit_request_id.is_some());
        self.submission.observed_replacement = false;
        self.submitted_draft_version = draft;
        self.outbound_normal.push_back(msg);
    }

    pub(super) fn observe_submission_activity(&mut self) {
        // 抢占时旧轮可能先上报完成。只有观察到新轮运行，才能把后续空闲当作它的终态。
        let flow = &mut self.submission;
        if self
            .active_foreground_execution_id
            .as_ref()
            .is_some_and(|id| Some(id) != flow.previous_execution.as_ref())
            || (flow.previous_execution.is_none()
                && self
                    .cua_turn
                    .as_ref()
                    .is_some_and(|t| Some(&t.turn_id) != flow.previous_turn.as_ref()))
        {
            flow.observed_replacement = true;
        }
    }

    pub(super) fn awaiting_replacement(&self) -> bool {
        // 前一条已发却没有执行投影时，后到的 running 可能仍然属于前一条。
        // 进度没有提交 ID，停止不能只依据执行 ID，还要撤回本次提交。
        let flow = &self.submission;
        (self.pending_submit_request_id.is_some() || flow.interrupted)
            && (flow.unprojected_predecessor
                || (!flow.observed_replacement
                    && flow.previous_execution.is_some()
                    && flow.previous_execution == self.active_foreground_execution_id))
    }

    pub(super) fn mark_interruption(&mut self) {
        self.submission.interrupted = true;
        self.show_interruption_when_idle();
    }

    fn interruption_notice(&self) -> &'static str {
        if self.is_zh() {
            "已优先处理新指令，旧任务可重提"
        } else {
            "New request prioritized. Ask again to resume."
        }
    }

    pub(super) fn show_interruption_when_idle(&mut self) -> bool {
        if !self.submission.interrupted || self.stopping.is_some() {
            return false;
        }
        if !self.submission.observed_replacement {
            return true;
        }
        if self.active_foreground_execution_id.is_none()
            && self.cua_turn.is_none()
            && self.pending_approval.is_none()
            && matches!(
                self.phase,
                ProgressPhase::Completed | ProgressPhase::Idle | ProgressPhase::Error
            )
        {
            self.accepted_submit_request_id = None;
            self.submission.interrupted = false;
            self.last_status_notice = Some(self.interruption_notice().into());
        }
        false
    }

    pub fn showing_interruption(&self) -> bool {
        self.last_status_notice.as_deref() == Some(self.interruption_notice())
            && !self.session_is_busy()
    }
}
