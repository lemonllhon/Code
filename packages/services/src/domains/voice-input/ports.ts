import type { VoiceChannelConfig, VoiceDictationEvent, VoiceLocalModelEntry } from "./contract.js";

export interface VoiceRecognizer {
  push(pcm: Uint8Array): Promise<void>;
  finish(): Promise<string>;
  close(): void;
}

export interface VoiceOpenOptions {
  signal: AbortSignal;
  onInterim: (text: string) => void;
  onFailure: (error: Error) => void;
}

export type OpenVoice = (
  channel: VoiceChannelConfig,
  options: VoiceOpenOptions,
) => Promise<VoiceRecognizer>;
export type VoiceErrorCode = Extract<VoiceDictationEvent, { type: "error" }>["code"];
export class VoiceError extends Error {
  constructor(
    readonly code: VoiceErrorCode,
    readonly permanent = false,
    readonly retryMs = 60000,
  ) {
    super(code);
  }
}

export interface LocalModels {
  list(): Promise<VoiceLocalModelEntry[]>;
  download(id: string): Promise<void>;
  cancel(id: string): void;
  remove(id: string): Promise<void>;
  open(id: string, options: VoiceOpenOptions): Promise<VoiceRecognizer>;
  dispose(): void;
}
