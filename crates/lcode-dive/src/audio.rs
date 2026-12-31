//! 16 kHz mono PCM resampling, framing, and optional Windows WASAPI microphone capture.
//!
//! Resampler and WASAPI raw-mic capture logic adapted from BUADive (commit ab3cfb13, The Unlicense):
//! - `crates/buadive-voice/src/resampler.rs`
//! - `crates/buadive-voice/src/raw_mic.rs`
//!
//! Strictly limited to audio capture and 16 kHz s16le framing; contains zero ASR engines,
//! zero model downloaders, and zero network transport.

use std::collections::VecDeque;
use std::f64::consts::PI;

use crate::protocol::{MAX_AUDIO_FRAMES, MAX_AUDIO_PCM_BYTES};

/// 16 kHz s16le mono = 32,000 bytes/sec -> 1,600 samples (3,200 bytes) per 100 ms frame.
pub const PCM_16K_SAMPLES_PER_FRAME: usize = MAX_AUDIO_PCM_BYTES / 2;

/// Stateful, anti-aliased windowed-sinc resampler converting arbitrary-rate interleaved mic
/// callbacks (e.g. 48 kHz / 44.1 kHz stereo WASAPI) into 16 kHz mono f32 PCM.
pub struct Resampler16k {
    src_rate: u32,
    channels: usize,
    step: f64,
    phase: f64,
    buf: Vec<f32>,
    half_taps: usize,
    cutoff_ratio: f64,
    locked_channel: Option<Option<usize>>,
    calib_frames: usize,
    calib_e0: f64,
    calib_e1: f64,
    hp_prev_x: f32,
    hp_prev_y: f32,
}

impl Resampler16k {
    pub fn new(src_rate: u32, channels: usize) -> Self {
        let src_rate = src_rate.max(8_000);
        let channels = channels.max(1);
        let step = src_rate as f64 / 16_000.0;
        let cutoff_ratio = if src_rate > 16_000 { 0.90 / step } else { 0.95 };
        let half_taps = 8usize;
        Self {
            src_rate,
            channels,
            step,
            phase: half_taps as f64,
            buf: vec![0.0f32; half_taps * 2],
            half_taps,
            cutoff_ratio,
            locked_channel: if channels == 1 { Some(Some(0)) } else { None },
            calib_frames: 0,
            calib_e0: 0.0,
            calib_e1: 0.0,
            hp_prev_x: 0.0,
            hp_prev_y: 0.0,
        }
    }

    #[inline]
    fn highpass_16k(&mut self, x: f32) -> f32 {
        let y = 0.969 * (self.hp_prev_y + x - self.hp_prev_x);
        self.hp_prev_x = x;
        self.hp_prev_y = if y.is_finite() { y } else { 0.0 };
        self.hp_prev_y.clamp(-1.0, 1.0)
    }

    pub fn push_interleaved(&mut self, interleaved: &[f32]) -> Vec<f32> {
        let frames = interleaved.len() / self.channels;
        if frames == 0 {
            return Vec::new();
        }

        if self.src_rate == 16_000 && self.channels == 1 {
            return interleaved
                .iter()
                .map(|&s| {
                    let clean = if s.is_finite() {
                        s.clamp(-1.0, 1.0)
                    } else {
                        0.0
                    };
                    self.highpass_16k(clean)
                })
                .collect();
        }

        self.buf.reserve(frames);
        if self.channels == 1 {
            for &s in interleaved {
                self.buf.push(if s.is_finite() {
                    s.clamp(-1.0, 1.0)
                } else {
                    0.0
                });
            }
        } else {
            if self.locked_channel.is_none() {
                for i in 0..frames {
                    let s0 = interleaved[i * self.channels] as f64;
                    let s1 = interleaved[i * self.channels + 1] as f64;
                    if s0.is_finite() {
                        self.calib_e0 += s0 * s0;
                    }
                    if s1.is_finite() {
                        self.calib_e1 += s1 * s1;
                    }
                }
                self.calib_frames += frames;
                if self.calib_frames >= (self.src_rate as usize / 5).max(1_600) {
                    let chosen = if self.calib_e1 > 1e-9 && self.calib_e0 < self.calib_e1 * 1e-4 {
                        Some(1)
                    } else if self.calib_e0 > 1e-9 && self.calib_e1 < self.calib_e0 * 1e-4 {
                        Some(0)
                    } else {
                        None
                    };
                    self.locked_channel = Some(chosen);
                }
            }
            let mode = self.locked_channel.unwrap_or(None);
            for i in 0..frames {
                let v = match mode {
                    Some(c) => interleaved[i * self.channels + c],
                    None => {
                        let mut sum = 0.0f32;
                        for c in 0..self.channels {
                            sum += interleaved[i * self.channels + c];
                        }
                        sum / self.channels as f32
                    }
                };
                self.buf.push(if v.is_finite() {
                    v.clamp(-1.0, 1.0)
                } else {
                    0.0
                });
            }
        }

        if self.src_rate == 16_000 {
            let start = self.half_taps * 2;
            let raw = self.buf[start..].to_vec();
            self.buf.truncate(start);
            return raw.into_iter().map(|s| self.highpass_16k(s)).collect();
        }

        let mut out = Vec::with_capacity(((frames as f64) / self.step).ceil() as usize + 2);
        let limit = (self.buf.len().saturating_sub(self.half_taps + 1)) as f64;
        let h = self.half_taps as isize;
        let fc = self.cutoff_ratio;
        let win_denom = (self.half_taps as f64) + 1.0;

        while self.phase < limit {
            let center = self.phase.floor() as isize;
            let frac = self.phase - center as f64;
            let mut acc = 0.0f64;
            let mut norm = 0.0f64;

            for k in -h..=h {
                let idx = (center + k) as usize;
                let x = (k as f64) - frac;
                let sinc = if x.abs() < 1e-9 {
                    1.0
                } else {
                    let arg = PI * fc * x;
                    arg.sin() / arg
                };
                let w = 0.5 * (1.0 + (PI * x / win_denom).cos());
                let coeff = sinc * w;
                acc += (self.buf[idx] as f64) * coeff;
                norm += coeff;
            }

            let sample = if norm.abs() > 1e-9 {
                (acc / norm) as f32
            } else {
                0.0
            };
            out.push(self.highpass_16k(sample.clamp(-1.0, 1.0)));
            self.phase += self.step;
        }

        let consume = (self.phase.floor() as usize).saturating_sub(self.half_taps);
        if consume > 0 && consume < self.buf.len() {
            self.buf.drain(0..consume);
            self.phase -= consume as f64;
        }

        out
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct EncodedAudioPacket {
    pub seq: u32,
    pub pcm_s16le: Vec<u8>,
    pub rms_level: f32,
}

/// Packs 16 kHz mono f32 samples into bridge-compliant 1..=3200 byte s16le frames (max 1200 frames).
pub struct Pcm16kPacketizer {
    pending: Vec<i16>,
    next_seq: u32,
    limit_reached: bool,
}

impl Default for Pcm16kPacketizer {
    fn default() -> Self {
        Self::new()
    }
}

impl Pcm16kPacketizer {
    pub fn new() -> Self {
        Self {
            pending: Vec::with_capacity(PCM_16K_SAMPLES_PER_FRAME * 2),
            next_seq: 0,
            limit_reached: false,
        }
    }

    pub fn limit_reached(&self) -> bool {
        self.limit_reached
    }

    pub fn frames_emitted(&self) -> u32 {
        self.next_seq
    }

    pub fn push_samples(&mut self, samples: &[f32]) -> Vec<EncodedAudioPacket> {
        if self.limit_reached {
            return Vec::new();
        }
        for &s in samples {
            let clamped = if s.is_finite() {
                s.clamp(-1.0, 1.0)
            } else {
                0.0
            };
            let scaled = (clamped * 32767.0).round().clamp(-32768.0, 32767.0) as i16;
            self.pending.push(scaled);
        }
        let mut packets = Vec::new();
        while self.pending.len() >= PCM_16K_SAMPLES_PER_FRAME {
            if self.next_seq >= MAX_AUDIO_FRAMES {
                self.pending.clear();
                self.limit_reached = true;
                break;
            }
            let chunk: Vec<i16> = self.pending.drain(0..PCM_16K_SAMPLES_PER_FRAME).collect();
            packets.push(self.encode_chunk(&chunk));
        }
        if self.next_seq >= MAX_AUDIO_FRAMES {
            self.pending.clear();
            self.limit_reached = true;
        }
        packets
    }

    /// Flushes any remaining tail samples as a valid even-byte s16le frame (<= 3200 bytes).
    pub fn finish(&mut self) -> Option<EncodedAudioPacket> {
        if self.pending.is_empty() || self.limit_reached || self.next_seq >= MAX_AUDIO_FRAMES {
            self.pending.clear();
            return None;
        }
        let chunk = std::mem::take(&mut self.pending);
        Some(self.encode_chunk(&chunk))
    }

    pub fn cancel(&mut self) {
        self.pending.clear();
    }

    fn encode_chunk(&mut self, samples: &[i16]) -> EncodedAudioPacket {
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        let mut energy = 0.0f64;
        for &sample in samples {
            let norm = sample as f64 / 32768.0;
            energy += norm * norm;
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let rms = if samples.is_empty() {
            0.0
        } else {
            ((energy / samples.len() as f64).sqrt() as f32 * 3.5).clamp(0.0, 1.0)
        };
        let seq = self.next_seq;
        self.next_seq += 1;
        EncodedAudioPacket {
            seq,
            pcm_s16le: bytes,
            rms_level: rms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadDecision {
    Continue,
    SpeechEnded,
    InitialSilenceTimeout,
}

/// Pure-Rust adaptive noise-floor speech endpoint detector for 100ms 16kHz PCM frames.
/// Detects speech onset and triggers automatic dictation finish after ~1.1s trailing silence.
#[derive(Debug, Clone)]
pub struct SpeechEndpointDetector {
    ambient_floor: f32,
    frames_seen: u32,
    consecutive_speech: u32,
    speech_detected: bool,
    trailing_silence_frames: u32,
}

impl Default for SpeechEndpointDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl SpeechEndpointDetector {
    const SPEECH_ONSET_FRAMES: u32 = 2;
    // 修复原因：700 ms 对中文口语换气过短，常把“帮我打开 / 浏览器”切碎成两轮；拉长至 1.0 s 减少误断句。
    const TRAILING_SILENCE_STOP_FRAMES: u32 = 10; // 约 1.0 s，停顿短于阈值时继续同一句。
    const INITIAL_SILENCE_TIMEOUT_FRAMES: u32 = 80; // 8.0s with no speech

    pub fn new() -> Self {
        Self {
            ambient_floor: 0.012,
            frames_seen: 0,
            consecutive_speech: 0,
            speech_detected: false,
            trailing_silence_frames: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    pub fn speech_detected(&self) -> bool {
        self.speech_detected
    }

    pub fn observe(&mut self, rms_level: f32) -> VadDecision {
        let level = if rms_level.is_finite() {
            rms_level.clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.frames_seen = self.frames_seen.saturating_add(1);
        let threshold = (self.ambient_floor * 2.4).clamp(0.018, 0.24);

        if level >= threshold {
            self.consecutive_speech = self.consecutive_speech.saturating_add(1);
            self.trailing_silence_frames = 0;
            if self.consecutive_speech >= Self::SPEECH_ONSET_FRAMES {
                self.speech_detected = true;
            }
            return VadDecision::Continue;
        }

        // Adapt noise floor slowly on quiet frames so room hum does not false-trigger.
        self.ambient_floor = (self.ambient_floor * 0.9 + level * 0.1).clamp(0.004, 0.10);
        self.consecutive_speech = 0;

        if self.speech_detected {
            self.trailing_silence_frames = self.trailing_silence_frames.saturating_add(1);
            if self.trailing_silence_frames >= Self::TRAILING_SILENCE_STOP_FRAMES {
                return VadDecision::SpeechEnded;
            }
        } else if self.frames_seen >= Self::INITIAL_SILENCE_TIMEOUT_FRAMES {
            return VadDecision::InitialSilenceTimeout;
        }
        VadDecision::Continue
    }
}

/// 麦克风连续采集，Host 按句工作。保留人声前沿，静默不上传。
/// 在前一句转写完成之前有界缓存下一句，不能把尾音、停顿或下一次插话串到上一句。
#[derive(Default)]
pub struct ConversationBuffer {
    detector: SpeechEndpointDetector,
    before: VecDeque<EncodedAudioPacket>,
    pending: VecDeque<(EncodedAudioPacket, bool)>,
    seq: u32,
}

impl ConversationBuffer {
    pub fn onset_pending(&self) -> bool {
        self.detector.consecutive_speech == 1 && !self.speaking()
    }

    pub fn speaking(&self) -> bool {
        self.detector.speech_detected()
    }

    pub fn push(&mut self, packet: EncodedAudioPacket) -> Result<(), &'static str> {
        let decision = self.detector.observe(packet.rms_level);
        self.before.push_back(packet);
        if self.before.len() > 5 {
            self.before.pop_front();
        }
        if !self.speaking() {
            return Ok(());
        }
        // 最多等待 12 秒。缓冲耗尽不得截断口令后继续执行。
        if self.pending.len() + self.before.len() > 120 {
            return Err("voice_backpressure");
        }
        while let Some(mut packet) = self.before.pop_front() {
            packet.seq = self.seq;
            self.seq += 1;
            let end = decision == VadDecision::SpeechEnded && self.before.is_empty();
            if self.seq >= MAX_AUDIO_FRAMES && !end {
                return Err("voice_too_long");
            }
            self.pending.push_back((packet, end));
            if end {
                self.seq = 0;
                self.detector.reset();
            }
        }
        Ok(())
    }

    pub fn pop(&mut self) -> Option<(EncodedAudioPacket, bool)> {
        self.pending.pop_front()
    }
}

#[derive(Debug, Clone)]
pub enum CaptureEvent {
    Packet(EncodedAudioPacket),
    LimitReached,
    Error(String),
}

pub struct MicCaptureHandle {
    #[cfg(windows)]
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    #[cfg(windows)]
    thread: Option<std::thread::JoinHandle<()>>,
    pub receiver: std::sync::mpsc::Receiver<CaptureEvent>,
}

impl MicCaptureHandle {
    #[cfg(all(windows, test))]
    pub(crate) fn simulated() -> Self {
        Self {
            stop: Default::default(),
            thread: None,
            receiver: std::sync::mpsc::channel().1,
        }
    }

    pub fn finish(mut self) -> Vec<CaptureEvent> {
        self.stop_inner();
        self.receiver.try_iter().collect()
    }

    pub fn stop(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        #[cfg(windows)]
        {
            self.stop.store(true, std::sync::atomic::Ordering::Release);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }
}

impl Drop for MicCaptureHandle {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

#[cfg(windows)]
pub fn start_default_mic_capture(
    continuous: bool,
    on_packet_notify: impl Fn() + Send + 'static,
) -> Result<MicCaptureHandle, String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, AudioCategory_Other, AudioClientProperties, IAudioCaptureClient,
        IAudioClient, IAudioClient2, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
        AUDCLNT_STREAMOPTIONS_RAW,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const BUFFER_100NS: i64 = 2_000_000;

    struct EventHandle(HANDLE);
    impl Drop for EventHandle {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (tx, rx) = mpsc::channel::<CaptureEvent>();

    let thread = std::thread::Builder::new()
        .name("lcode-dive-mic".into())
        .spawn(move || unsafe {
            if let Err(err) = CoInitializeEx(None, COINIT_MULTITHREADED).ok() {
                let _ = ready_tx.send(Err(format!("COM init failed: {err}")));
                return;
            }
            let run_result = (|| -> Result<(), String> {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                        .map_err(|e| format!("audio enumerator unavailable: {e}"))?;
                let device = enumerator
                    .GetDefaultAudioEndpoint(eCapture, eConsole)
                    .map_err(|e| format!("no default microphone: {e}"))?;
                let client: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e| format!("activate audio client failed: {e}"))?;
                // Prefer raw unprocessed stream like BUADive; ignore error if driver lacks RAW support.
                if let Ok(client2) = windows::core::Interface::cast::<IAudioClient2>(&client) {
                    let props = AudioClientProperties {
                        cbSize: std::mem::size_of::<AudioClientProperties>() as u32,
                        bIsOffload: false.into(),
                        eCategory: AudioCategory_Other,
                        Options: AUDCLNT_STREAMOPTIONS_RAW,
                    };
                    let _ = client2.SetClientProperties(&props);
                }
                let format = client
                    .GetMixFormat()
                    .map_err(|e| format!("get mix format failed: {e}"))?;
                let (tag, bits, sample_rate, channels) = (
                    (*format).wFormatTag,
                    (*format).wBitsPerSample,
                    (*format).nSamplesPerSec,
                    usize::from((*format).nChannels),
                );
                let init_res = client.Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                    BUFFER_100NS,
                    0,
                    format,
                    None,
                );
                CoTaskMemFree(Some(format.cast_const().cast()));
                init_res.map_err(|e| format!("audio initialize failed: {e}"))?;
                if bits != 32
                    || channels == 0
                    || (tag != WAVE_FORMAT_IEEE_FLOAT && tag != WAVE_FORMAT_EXTENSIBLE)
                {
                    return Err(format!("unsupported mic format tag={tag} bits={bits}"));
                }
                let filled = EventHandle(
                    CreateEventW(None, false, false, None)
                        .map_err(|e| format!("create event failed: {e}"))?,
                );
                client
                    .SetEventHandle(filled.0)
                    .map_err(|e| format!("set event handle failed: {e}"))?;
                let capture: IAudioCaptureClient = client
                    .GetService()
                    .map_err(|e| format!("capture service failed: {e}"))?;
                client
                    .Start()
                    .map_err(|e| format!("audio start failed: {e}"))?;

                let _ = ready_tx.send(Ok(()));
                let mut resampler = Resampler16k::new(sample_rate, channels);
                let mut packetizer = Pcm16kPacketizer::new();
                let mut silence = Vec::<f32>::new();

                while !stop_flag.load(Ordering::Acquire) {
                    WaitForSingleObject(filled.0, 100);
                    while capture.GetNextPacketSize().unwrap_or(0) > 0 {
                        let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0u32, 0u32);
                        if capture
                            .GetBuffer(&mut data, &mut frames, &mut flags, None, None)
                            .is_err()
                        {
                            break;
                        }
                        let len = frames as usize * channels;
                        let mono = if (flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0
                            || data.is_null()
                        {
                            silence.resize(len, 0.0);
                            resampler.push_interleaved(&silence[..len])
                        } else {
                            let slice = std::slice::from_raw_parts(data.cast::<f32>(), len);
                            resampler.push_interleaved(slice)
                        };
                        let _ = capture.ReleaseBuffer(frames);
                        for packet in packetizer.push_samples(&mono) {
                            let _ = tx.send(CaptureEvent::Packet(packet));
                            on_packet_notify();
                        }
                        if continuous {
                            // 连续对话的上限按每一句计算，不按麦克风打开时长计算。
                            packetizer.next_seq = 0;
                        } else if packetizer.limit_reached() {
                            let _ = tx.send(CaptureEvent::LimitReached);
                            on_packet_notify();
                            stop_flag.store(true, Ordering::Release);
                            break;
                        }
                    }
                }
                if let Some(tail) = packetizer.finish() {
                    let _ = tx.send(CaptureEvent::Packet(tail));
                    on_packet_notify();
                }
                let _ = client.Stop();
                Ok(())
            })();

            if let Err(err) = run_result {
                let _ = ready_tx.send(Err(err.clone()));
                let _ = tx.send(CaptureEvent::Error(err));
                on_packet_notify();
            }
            CoUninitialize();
        })
        .map_err(|e| format!("spawn mic thread failed: {e}"))?;

    match ready_rx.recv() {
        Ok(Ok(())) => Ok(MicCaptureHandle {
            stop,
            thread: Some(thread),
            receiver: rx,
        }),
        Ok(Err(err)) => {
            let _ = thread.join();
            Err(err)
        }
        Err(_) => {
            let _ = thread.join();
            Err("mic thread exited before ready".into())
        }
    }
}

#[cfg(not(windows))]
pub fn start_default_mic_capture(
    _continuous: bool,
    _on_packet_notify: impl Fn() + Send + 'static,
) -> Result<MicCaptureHandle, String> {
    Err("native microphone capture not implemented for this platform yet".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_48k_stereo_and_packetizes_within_3200_byte_contract() {
        let mut resampler = Resampler16k::new(48_000, 2);
        let mut packetizer = Pcm16kPacketizer::new();
        let mut packets = Vec::new();
        for chunk_idx in 0..50 {
            let mut chunk = Vec::with_capacity(480 * 2);
            for i in 0..480 {
                let t = (chunk_idx * 480 + i) as f64 / 48_000.0;
                let s = (2.0 * PI * 880.0 * t).sin() as f32 * 0.4;
                chunk.push(s);
                chunk.push(s);
            }
            let mono = resampler.push_interleaved(&chunk);
            packets.extend(packetizer.push_samples(&mono));
        }
        if let Some(tail) = packetizer.finish() {
            packets.push(tail);
        }
        assert!(
            packets.len() >= 4,
            "expected ~500ms of packets, got {}",
            packets.len()
        );
        for (idx, packet) in packets.iter().enumerate() {
            assert_eq!(packet.seq, idx as u32);
            assert!(!packet.pcm_s16le.is_empty());
            assert!(packet.pcm_s16le.len() <= MAX_AUDIO_PCM_BYTES);
            assert_eq!(packet.pcm_s16le.len() % 2, 0);
        }
        assert!(packets[1].rms_level > 0.2);
    }
}
