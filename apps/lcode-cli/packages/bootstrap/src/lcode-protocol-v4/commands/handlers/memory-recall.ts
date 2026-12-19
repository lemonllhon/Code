import {
  normalizeMutedMemoryFilename,
  type CommandEnvelope,
  type CommandPayloadMap,
  type CommandResult,
} from "@lcode/shared/lcode-protocol-v4";
import { V4CommandNoopError } from "../../v4-gateway.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";

const MEMORY_RECALL_MUTE_UNCHANGED = "noop.memoryRecallMuteUnchanged";

async function setMutedMemoryRecall(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["setMutedMemoryRecall"];
  const normalized = normalizeMutedMemoryFilename(payload.filename);
  if (!normalized) {
    throw Object.assign(new Error(`Invalid memory recall filename: ${payload.filename}`), {
      reasonCode: "proto.invalidPayload",
    });
  }
  const record = requireRecord(host, envelope.sessionId);
  const result = await record.app.runtime.setMutedMemoryRecall({
    filename: normalized,
    muted: payload.muted,
    traceContext: record.traceContext,
  });
  if (!result.changed) {
    throw new V4CommandNoopError(MEMORY_RECALL_MUTE_UNCHANGED);
  }
  return undefined;
}

export const memoryRecallHandlers = {
  setMutedMemoryRecall,
};
