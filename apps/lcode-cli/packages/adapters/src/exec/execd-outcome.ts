import type { ExecdOutcome, ExecdStreamOutcome } from "./execd-protocol.types.js";

function isStream(value: ExecdStreamOutcome | undefined): boolean {
  return (
    typeof value?.text === "string" &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0 &&
    typeof value.truncated === "boolean"
  );
}

export function isExecdOutcome(value: ExecdOutcome | undefined): boolean {
  return (
    !!value &&
    ["completed", "failed", "cancelled", "spawn_error", "timed_out"].includes(value.status) &&
    ["builtin", "external"].includes(value.engine) &&
    Number.isFinite(value.duration_ms) &&
    typeof value.timed_out === "boolean" &&
    typeof value.cancelled === "boolean" &&
    isStream(value.stdout) &&
    isStream(value.stderr)
  );
}
