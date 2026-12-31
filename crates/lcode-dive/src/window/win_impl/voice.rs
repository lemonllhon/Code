use super::*;
use crate::audio::{ConversationBuffer, EncodedAudioPacket};

pub(super) fn stop_mic_if_any(rt: &mut WindowRuntime, cancel_host: bool) {
    if let Some(attempt) = rt.active_attempt_id.take() {
        if cancel_host {
            let req = next_req_id(rt, "dict-cancel");
            let _ = rt.state.queue_dictation_cancel(req, attempt);
            flush_to_stdout(rt);
        }
    }
    rt.state.end_voice_session();
    rt.pending_approval_by_sentence.clear();
    rt.approval_at_onset = None;
    rt.conversation = ConversationBuffer::default();
    rt.vad.reset();
    rt.waveform_bars = [0.; 12];
    if let Some(mic) = rt.mic.take() {
        mic.stop();
    }
}

fn fail(rt: &mut WindowRuntime, zh: &str, en: &str) {
    stop_mic_if_any(rt, true);
    rt.state.last_dictation_error = Some(if rt.state.is_zh() { zh } else { en }.into());
    rt.mode = IslandMode::Compact;
}

fn start_attempt(rt: &mut WindowRuntime) {
    let attempt = next_req_id(rt, "attempt");
    let req = next_req_id(rt, "dict-start");
    if rt
        .state
        .queue_dictation_start(req, attempt.clone())
        .is_err()
    {
        fail(rt, "听写未连接，请重新打开助手", "Reconnect the assistant");
        return;
    }
    rt.active_attempt_id = Some(attempt);
    flush_to_stdout(rt);
}

fn send_packet(rt: &mut WindowRuntime, pkt: EncodedAudioPacket) -> bool {
    let Some(id) = rt.active_attempt_id.clone() else {
        return false;
    };
    let seq = pkt.seq;
    if rt
        .state
        .queue_dictation_audio(id, seq, STANDARD.encode(&pkt.pcm_s16le))
        .is_err()
    {
        fail(rt, "音频传输中断，请重试", "Audio interrupted. Try again.");
        return false;
    }
    if seq == 0 && rt.state.continuous_listening {
        // 在上一句结束前说出的“确认”不能用于后来才出现的审批。
        if let Some(approval) = rt.pending_approval_by_sentence.pop_front() {
            rt.state.bind_voice_approval(approval);
        }
    }
    flush_to_stdout(rt);
    true
}

fn finish_sentence(rt: &mut WindowRuntime) {
    if rt.state.voice_finishing {
        return;
    }
    let Some(id) = rt.active_attempt_id.clone() else {
        return;
    };
    if !rt.state.continuous_listening {
        if let Some(mic) = rt.mic.take() {
            for ev in mic.finish() {
                match ev {
                    CaptureEvent::Packet(p) => {
                        if !send_packet(rt, p) {
                            return;
                        }
                    }
                    CaptureEvent::Error(_) => {
                        fail(rt, "录音中断", "Recording interrupted");
                        return;
                    }
                    CaptureEvent::LimitReached => {}
                }
            }
        }
        rt.waveform_bars = [0.; 12];
    }
    let req = next_req_id(rt, "dict-finish");
    if rt.state.queue_dictation_finish(req, id).is_err() {
        fail(rt, "无法结束当前听写", "Cannot finish dictation");
    }
    flush_to_stdout(rt);
}

fn drain_speech(rt: &mut WindowRuntime) {
    if rt.state.voice_finishing || !rt.state.active_dictation.as_ref().is_some_and(|d| d.ready) {
        return;
    }
    while let Some((p, end)) = rt.conversation.pop() {
        if !send_packet(rt, p) {
            break;
        }
        if end {
            finish_sentence(rt);
            break;
        }
    }
    rt.state.voice_speaking = rt.conversation.speaking();
}

pub(super) fn handle_audio(rt: &mut WindowRuntime, ev: CaptureEvent) {
    if rt.mic.is_none() {
        return;
    }
    match ev {
        CaptureEvent::Packet(packet) => {
            let level = packet.rms_level;
            rt.waveform_bars.rotate_left(1);
            rt.waveform_bars[11] = level;
            if rt.state.continuous_listening {
                let was_speaking = rt.conversation.speaking();
                if rt.conversation.push(packet).is_err() {
                    fail(
                        rt,
                        "语音过长或转写积压，已停止聆听",
                        "Speech too long or transcription stalled",
                    );
                    return;
                }
                if rt.conversation.onset_pending() {
                    // 以第一帧人声的审批为准，等待第二帧判定人声时可能已经切换请求。
                    rt.approval_at_onset = rt
                        .state
                        .pending_approval
                        .as_ref()
                        .map(|a| a.interaction_id.clone());
                }
                if !was_speaking && rt.conversation.speaking() {
                    rt.pending_approval_by_sentence
                        .push_back(rt.approval_at_onset.take());
                    rt.state.last_status_notice = None;
                }
                drain_speech(rt);
            } else if send_packet(rt, packet) && rt.state.assistant_prefs.vad_silence_auto_stop {
                match rt.vad.observe(level) {
                    VadDecision::SpeechEnded => finish_sentence(rt),
                    VadDecision::InitialSilenceTimeout => {
                        fail(rt, "未检测到说话，已停止录音", "No speech detected")
                    }
                    VadDecision::Continue => {}
                }
            }
        }
        CaptureEvent::LimitReached => finish_sentence(rt),
        CaptureEvent::Error(_) => fail(rt, "录音中断，请检查麦克风", "Check your microphone"),
    }
}

pub(super) fn stop_task(rt: &mut WindowRuntime, keep_listening: bool) {
    // 先通知 Host 停止与接管，再回收录音线程，避免音频设备清理阻塞任务中断。
    let req = next_req_id(rt, "stop");
    let result = if keep_listening {
        rt.state.queue_voice_stop(req)
    } else {
        rt.state.queue_task_stop(req)
    };
    if result.is_err() {
        rt.state.last_status_notice = Some(if rt.state.is_zh() {
            "无法停止，请检查助手连接".into()
        } else {
            "Stop failed. Check connection.".into()
        });
    }
    flush_to_stdout(rt);
    if keep_listening {
        // 语音喊停只结束任务。丢弃已缓存的插话，已标记 interrupted 的当前句只允许结束听写。
        rt.conversation = ConversationBuffer::default();
        rt.pending_approval_by_sentence.clear();
        rt.approval_at_onset = None;
        rt.state.voice_speaking = false;
        if rt.state.active_dictation.is_some() && !rt.state.voice_finishing {
            finish_sentence(rt);
        }
    } else {
        stop_mic_if_any(rt, true);
    }
}

pub(super) fn on_voice_update(hwnd: HWND, rt: &mut WindowRuntime) {
    if let Some(reflex) = rt.state.pending_voice_reflex.take() {
        match reflex {
            LocalVoiceReflex::StopOrTakeover => {
                stop_task(rt, rt.state.continuous_listening);
            }
            LocalVoiceReflex::ResolveApproval(decision) => {
                let req = next_req_id(rt, "voice-approve");
                let _ = rt.state.queue_resolve_approval(req, decision);
            }
        }
    }
    if rt.state.pending_auto_submit && rt.state.pending_submit_request_id.is_none() {
        let req = next_req_id(rt, "voice-submit");
        if rt.state.queue_voice_submit(req).is_err() {
            rt.state.last_status_notice = Some(
                if rt.state.is_zh() {
                    "语音指令未发送，请检查会话或目标权限"
                } else {
                    "Could not submit voice command. Check the session and target."
                }
                .into(),
            );
        }
    }
    if rt.active_attempt_id.is_none() {
        return;
    }
    if rt.state.voice_exit_requested
        || (rt.state.continuous_listening && !rt.state.continuous_voice_allowed())
        || rt
            .state
            .voice_summary
            .as_ref()
            .is_some_and(|v| !v.enabled || !v.available)
    {
        stop_mic_if_any(rt, true);
        rt.mode = collapse_target(&rt.state);
        return;
    }
    let Some(attempt) = rt.state.active_dictation.as_ref() else {
        if rt.state.continuous_listening && rt.state.binding_active {
            // 只在上一句 Final 到达后续订，麦克风不中断，转写期间的插话保存在有界队列。
            start_attempt(rt);
        } else {
            let reveal_draft = !rt.state.draft_text.is_empty() && !rt.state.voice_can_submit();
            stop_mic_if_any(rt, false);
            if reveal_draft {
                rt.mode = IslandMode::Expanded;
            }
        }
        return;
    };
    if !attempt.ready || rt.state.voice_finishing {
        return;
    }
    if rt.mic.is_none() {
        // 只有取得当前绑定的采音租约后才打开设备。
        let raw_hwnd = hwnd.0 as isize;
        match start_default_mic_capture(rt.state.continuous_listening, move || unsafe {
            let _ = PostMessageW(
                Some(HWND(raw_hwnd as *mut _)),
                WM_AUDIO_EVENT,
                WPARAM(0),
                LPARAM(0),
            );
        }) {
            Ok(handle) => rt.mic = Some(handle),
            Err(_) => {
                fail(
                    rt,
                    "麦克风不可用或未授权",
                    "Microphone unavailable or denied",
                );
                return;
            }
        }
    }
    if rt.state.continuous_listening {
        drain_speech(rt);
    }
}

pub(super) fn toggle_mic_capture(hwnd: HWND, rt: &mut WindowRuntime) {
    if rt.active_attempt_id.is_some() {
        if rt.state.continuous_listening || rt.state.voice_finishing || rt.mic.is_none() {
            stop_mic_if_any(rt, true);
            rt.mode = collapse_target(&rt.state);
        } else {
            finish_sentence(rt);
        }
    } else {
        if !rt
            .state
            .voice_summary
            .as_ref()
            .is_some_and(|s| s.enabled && s.available)
        {
            let req = next_req_id(rt, "nav-voice");
            let _ = rt.state.queue_navigate(req, NavDestination::SettingsVoice);
            flush_to_stdout(rt);
            return;
        }
        rt.state.last_status_notice = None;
        rt.state.last_voice_text = None;
        rt.state.continuous_listening = rt.state.continuous_voice_allowed();
        focus::release();
        rt.mode = IslandMode::Compact;
        start_attempt(rt);
    }
    ensure_anim_timer(hwnd, rt);
}

#[cfg(test)]
mod tests;
