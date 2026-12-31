use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct StopRequest {
    request_id: String,
    execution: Option<String>,
    submit: Option<String>,
    waiting_turn: Option<String>,
    failed: bool,
}

impl MinimalShellState {
    pub fn has_stoppable_work(&self) -> bool {
        self.active_foreground_execution_id.is_some()
            || self.cua_turn.is_some()
            || self.pending_submit_request_id.is_some()
            || self.accepted_submit_request_id.is_some()
    }

    pub(super) fn stop_in_progress(&self) -> bool {
        self.stopping.as_ref().is_some_and(|s| !s.failed)
    }

    pub(super) fn stop_owns_submission(&self, request: &str) -> bool {
        self.stopping
            .as_ref()
            .and_then(|stop| stop.submit.as_deref())
            == Some(request)
    }

    pub fn stop_caption(&self) -> Option<&'static str> {
        Some(match (self.stopping.as_ref()?.failed, self.is_zh()) {
            (false, true) => "正在停止…",
            (false, false) => "Stopping…",
            (true, true) => "停止未确认，请重试",
            (true, false) => "Stop unconfirmed. Retry.",
        })
    }

    pub fn queue_task_stop(&mut self, request_id: String) -> Result<(), BridgeErrorCode> {
        // 先截断尚未发出的语音和草稿。只清队列，不删除手写草稿；旧转写回调不可重启任务。
        self.end_voice_session();
        self.queue_voice_stop(request_id)
    }

    pub(crate) fn queue_voice_stop(&mut self, request_id: String) -> Result<(), BridgeErrorCode> {
        let cancel_replacement = self.awaiting_replacement();
        self.discard_unsent_input();
        self.pending_voice_reflex = None;
        let Some(binding) = self.binding.clone() else {
            return Err(BridgeErrorCode::BindingMismatch);
        };
        if !self.handshake_accepted || !self.binding_active {
            return Err(BridgeErrorCode::StaleGeneration);
        }
        if self.stop_in_progress() {
            return Ok(());
        }
        if !self.has_stoppable_work() {
            return Ok(());
        }
        self.last_status_notice = None;
        // 接管只收回设备，不能取消模型。两条高优先级命令独立发出，互不等待回执。
        let execution = self.active_foreground_execution_id.clone();
        let submit = self
            .pending_submit_request_id
            .clone()
            .or_else(|| self.accepted_submit_request_id.clone());
        let mut waiting_turn = None;
        if let Some(id) = &execution {
            self.queue_stop(&request_id, id)?;
        }
        if let Some(id) = submit
            .as_ref()
            .filter(|_| execution.is_none() || cancel_replacement)
        {
            // sendText 已接收、首个 execution 投影尚未到来时，只准按本次提交身份撤销。
            // 抢占时屏幕仍可能显示旧 execution，另用独立请求撤回新的在途提交。
            self.enqueue_outbound(AssistantToHostMessage::CancelSubmission {
                request_id: if execution.is_some() {
                    format!("{request_id}-cancel")
                } else {
                    request_id.clone()
                },
                binding_id: binding.binding_id,
                binding_generation: binding.binding_generation,
                expected_submit_request_id: id.clone(),
            })?;
        }
        if let Some(turn_id) = self.cua_turn.as_ref().map(|turn| turn.turn_id.clone()) {
            self.queue_takeover(format!("{request_id}-takeover"), &turn_id)?;
            if execution.is_none() && submit.is_none() {
                waiting_turn = Some(turn_id);
            }
        }
        self.stopping = Some(StopRequest {
            request_id,
            failed: false,
            execution,
            submit,
            waiting_turn,
        });
        Ok(())
    }

    pub(super) fn observe_stop_progress(&mut self) {
        if self.active_foreground_execution_id.is_none()
            && self.cua_turn.is_none()
            && matches!(
                self.phase,
                ProgressPhase::Completed | ProgressPhase::Idle | ProgressPhase::Error
            )
        {
            if self.show_interruption_when_idle() {
                return;
            }
            // 终态早于发送回执时，迟到的回执不能重新显示停止按钮或清空原稿。
            if let Some(stop) = &self.stopping {
                if stop.execution.is_none()
                    && stop.submit.is_some()
                    && self.pending_submit_request_id == stop.submit
                {
                    // 首次订阅的空白快照不代表在途提交已经撤销，仍等本次请求的控制回执。
                    return;
                }
                if self.pending_submit_request_id == stop.submit {
                    self.pending_submit_request_id = None;
                    self.submitted_draft_version = None;
                }
            }
            self.accepted_submit_request_id = None;
            self.stopping = None;
            return;
        }
        let Some(mut stop) = self.stopping.take() else {
            return;
        };
        // 重建小窗时 CUA 可能先于执行投影抵达。仅在同一轮可证明执行归属时补发一次。
        if let Some(turn_id) = &stop.waiting_turn {
            if !self
                .cua_turn
                .as_ref()
                .is_some_and(|turn| &turn.turn_id == turn_id)
            {
                return;
            }
            if let Some(execution) = self.active_foreground_execution_id.clone() {
                stop.waiting_turn = None;
                stop.failed = self.queue_stop(&stop.request_id, &execution).is_err();
                stop.execution = Some(execution);
            }
        } else if let Some(execution) = &self.active_foreground_execution_id {
            if stop.execution.as_ref().is_some_and(|old| old != execution) {
                if self.pending_submit_request_id == stop.submit {
                    self.pending_submit_request_id = None;
                    self.submitted_draft_version = None;
                }
                return;
            }
            stop.execution = Some(execution.clone());
        }
        self.stopping = Some(stop);
    }

    pub(super) fn accept_stop_ack(
        &mut self,
        id: &str,
        status: ControlAckStatus,
        reason: Option<&str>,
    ) {
        let Some(stop) = self.stopping.as_mut().filter(|s| s.request_id == id) else {
            return;
        };
        // stop 回执没有 turnId。Accepted 只代表控制被受理，仍由宿主进度决定运行终态。
        stop.failed = !matches!(
            status,
            ControlAckStatus::Accepted | ControlAckStatus::Duplicate
        );
        if (!stop.failed && reason == Some("submission_cancelled"))
            || (status == ControlAckStatus::Stale && reason == Some("submission_settled"))
        {
            if self.pending_submit_request_id == stop.submit {
                self.pending_submit_request_id = None;
                self.submitted_draft_version = None;
            }
            if self.accepted_submit_request_id == stop.submit {
                self.accepted_submit_request_id = None;
            }
            self.last_status_notice = None;
            self.stopping = None;
        }
    }
}
