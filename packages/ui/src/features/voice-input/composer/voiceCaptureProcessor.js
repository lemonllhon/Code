/* global AudioWorkletProcessor, registerProcessor */
// 在音频线程读取单声道数据。停止标记跟在最后一块之后，避免网络慢时丢失尾音。
class VoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.done = false;
    this.port.onmessage = () => {
      this.done = true;
      this.port.postMessage(null);
    };
  }
  process(inputs) {
    if (this.done) return false;
    const mono = inputs[0]?.[0];
    if (mono?.length) this.port.postMessage(mono);
    return true;
  }
}
registerProcessor("lcode-voice-capture", VoiceCaptureProcessor);
