use super::*;

/// 过滤无实质指令的单字/叠字语气词（如“呃。”“嗯”“uh”），避免在连续聆听下误发空轮次。
fn is_filler_utterance(raw: &str) -> bool {
    let cleaned: String = raw
        .trim()
        .trim_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '。' | '，' | '！' | '？' | '、' | '…' | '.' | ',' | '!' | '?' | '~'
                )
        })
        .to_ascii_lowercase();
    if cleaned.is_empty() {
        return true;
    }
    matches!(
        cleaned.as_str(),
        "呃" | "呃呃"
            | "额"
            | "额额"
            | "嗯"
            | "嗯嗯"
            | "啊"
            | "啊啊"
            | "哦"
            | "哦哦"
            | "噢"
            | "诶"
            | "哎"
            | "唔"
            | "uh"
            | "um"
            | "er"
            | "ah"
            | "hmm"
            | "huh"
    )
}

impl PendingApprovalSummary {
    pub(crate) fn inline_decision_allowed(&self) -> bool {
        matches!((&self.allow_once_option_id,&self.deny_option_id),(Some(allow),Some(deny)) if !allow.trim().is_empty() && !deny.trim().is_empty() && allow!=deny)
    }
}

impl MinimalShellState {
    pub fn voice_can_submit(&self) -> bool {
        self.assistant_prefs.voice_auto_submit
            && (self.assistant_prefs.smooth_action_mode
                || matches!(self.selected_mode, AssistantMode::Auto | AssistantMode::Ask))
    }

    pub fn continuous_voice_allowed(&self) -> bool {
        self.voice_can_submit() && self.assistant_prefs.vad_silence_auto_stop
    }

    pub fn bind_voice_approval(&mut self, approval: Option<String>) {
        if let Some(d) = self.active_dictation.as_mut() {
            d.approval_at_speech = approval;
        }
    }

    pub fn end_voice_session(&mut self) {
        self.active_dictation = None;
        self.continuous_listening = false;
        self.voice_finishing = false;
        self.voice_speaking = false;
        self.pending_voice_reflex = None;
        self.pending_auto_submit = false;
        self.pending_voice_text = None;
        self.voice_exit_requested = false;
        self.outbound_audio.clear();
        self.outbound_normal
            .retain(|msg| !matches!(msg, AssistantToHostMessage::DictationStart { .. }));
    }

    /// 原生 EDIT 在本次消息之后才更新。定稿必须从识别结果提交，不能读编辑框、拼入或清空手写草稿。
    pub fn queue_voice_submit(
        &mut self,
        request_id: impl Into<String>,
    ) -> Result<(), BridgeErrorCode> {
        if self.pending_submit_request_id.is_some() {
            return Err(BridgeErrorCode::DuplicateRequest);
        }
        self.pending_auto_submit = false;
        let text = self
            .pending_voice_text
            .take()
            .ok_or(BridgeErrorCode::InvalidFrame)?;
        self.queue_message(request_id.into(), text, None)
    }

    pub(super) fn accept_transcript(
        &mut self,
        id: String,
        generation: u64,
        seq: u64,
        kind: DictationEventKind,
        text: Option<String>,
    ) {
        // 只有本地 Start 可以创建一次听写。迟到的 Final 不能复活已取消或已结算的录音。
        let Some(dict) = self.active_dictation.as_mut() else {
            return;
        };
        if dict.attempt_id != id || generation < dict.channel_generation {
            return;
        }
        if generation > dict.channel_generation {
            dict.channel_generation = generation;
            dict.last_event_seq = None;
            dict.interim_preview.clear();
        }
        if dict.last_event_seq.is_some_and(|prev| seq <= prev) {
            return;
        }
        dict.last_event_seq = Some(seq);
        let line = text.unwrap_or_default();
        let line = line.trim();
        let work = self.cua_turn.is_some() || self.active_foreground_execution_id.is_some();
        let approval_matches = self.pending_approval.as_ref().is_some_and(|a| {
            a.inline_decision_allowed()
                && Some(&a.interaction_id) == dict.approval_at_speech.as_ref()
        });
        match kind {
            DictationEventKind::Ready => dict.ready = true,
            DictationEventKind::Fallback => dict.interim_preview.clear(),
            DictationEventKind::Interim => {
                dict.interim_preview = line.to_owned();
                // 中间稿唯一允许的控制是停止。识别修正后也不把这句话再次作为操作派发。
                if self.assistant_prefs.voice_auto_submit
                    && !dict.interrupted
                    && matches!(
                        classify_local_voice_reflex(line, work, false),
                        Some(LocalVoiceReflex::StopOrTakeover)
                    )
                {
                    dict.interrupted = true;
                    self.pending_voice_reflex = Some(LocalVoiceReflex::StopOrTakeover);
                    self.pending_voice_text = None;
                    self.pending_auto_submit = false;
                }
            }
            DictationEventKind::Final => {
                let interrupted = dict.interrupted;
                let stale_approval = dict.approval_at_speech.is_some() && !approval_matches;
                self.active_dictation = None;
                self.voice_finishing = false;
                self.voice_speaking = false;
                if line.is_empty() {
                    return;
                }
                self.last_voice_text = Some(line.to_owned());
                if self.continuous_listening
                    && matches!(
                        line.trim_end_matches(['。', '！', '!', '.'])
                            .to_ascii_lowercase()
                            .as_str(),
                        "结束对话"
                            | "关闭麦克风"
                            | "停止聆听"
                            | "停止录音"
                            | "stop listening"
                            | "end conversation"
                    )
                {
                    self.voice_exit_requested = true;
                    return;
                }
                // “停止聆听”的前半句可能已经触发停止，完整退出口令仍须生效。
                if interrupted {
                    return;
                }
                if !self.assistant_prefs.voice_auto_submit {
                    self.draft_text.push_str(line);
                    self.draft_version += 1;
                    return;
                }
                if let Some(command) = classify_local_voice_reflex(line, work, approval_matches) {
                    self.pending_voice_reflex = Some(command);
                    self.pending_voice_text = None;
                    self.pending_auto_submit = false;
                    return;
                }
                if self.continuous_listening
                    && classify_local_voice_reflex(line, true, false).is_some()
                {
                    // 待机时说“停止”结束聆听，不能在下一轮把旧停止口令当成新任务。
                    self.voice_exit_requested = true;
                    return;
                }
                // 审批在这句话转写期间已撤销或更换，旧的答复不能作为下一条通用操作派发。
                if stale_approval && classify_local_voice_reflex(line, false, true).is_some() {
                    return;
                }
                if is_filler_utterance(line) {
                    return;
                }
                if self.pending_approval.is_some() {
                    self.last_status_notice = Some(
                        if self.is_zh() {
                            "请确认当前请求或拒绝操作"
                        } else {
                            "Confirm or deny the current request"
                        }
                        .into(),
                    );
                    return;
                }
                if self.voice_can_submit() {
                    if self.pending_voice_text.is_some() {
                        self.last_status_notice = Some(
                            if self.is_zh() {
                                "上一句尚未提交，请稍后重说"
                            } else {
                                "Previous message pending. Please repeat later."
                            }
                            .into(),
                        );
                        return;
                    }
                    self.pending_voice_text = Some(line.to_owned());
                    self.pending_auto_submit = true;
                } else {
                    self.draft_text.push_str(line);
                    self.draft_version += 1;
                }
            }
            DictationEventKind::Error | DictationEventKind::Busy => {
                self.end_voice_session();
                self.last_dictation_error = Some(
                    match (kind, self.is_zh()) {
                        (DictationEventKind::Busy, true) => "麦克风正被其他窗口占用",
                        (DictationEventKind::Busy, false) => "Microphone in use",
                        (_, true) => "听写中断，请检查语音配置",
                        _ => "Dictation interrupted. Check voice settings.",
                    }
                    .into(),
                );
            }
        }
    }
}
