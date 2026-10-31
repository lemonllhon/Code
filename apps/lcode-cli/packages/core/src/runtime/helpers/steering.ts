import type { ModelInputMessage } from "../deps.js";

export const MAX_TURN_STEER_INPUT_BYTES = 200_000;

const TURN_STEER_INPUT_PREVIEW_CHARS = 200;

export function measureUtf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function previewInput(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= TURN_STEER_INPUT_PREVIEW_CHARS) return normalized;
  return `${normalized.slice(0, TURN_STEER_INPUT_PREVIEW_CHARS)}...`;
}

export function findLatestUserMessageFromEnd(messages: ModelInputMessage[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") {
      return messages.length - 1 - index;
    }
  }
  return undefined;
}

export { cloneMessageForFork, clonePartForFork } from "@lcode/contracts";
