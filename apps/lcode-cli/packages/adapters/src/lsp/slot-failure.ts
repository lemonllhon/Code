import type { LspQuery } from "@lcode/contracts";
import { isNonFatalSlotRequestError, LspError } from "./cursor-position.js";
import {
  alignSoftGeneration,
  validateSource,
  type BatchSlotContext,
  type QueuedSourceSnapshot,
} from "./slot-context.js";

export async function settleSlotAttemptFailure(params: {
  slot: BatchSlotContext;
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >;
  source: QueuedSourceSnapshot;
  generation: number;
  reused: boolean;
  allowSoftRetry: boolean;
  allowServerExitRetry: boolean;
  softRetriesUsed: number;
  serverExitRetriesUsed: number;
  error: unknown;
  signal: AbortSignal;
}) {
  const { slot, request, source, error, signal } = params;
  let { generation, reused } = params;
  const { softRetriesUsed, serverExitRetriesUsed } = params;
  if (
    isNonFatalSlotRequestError(
      error,
      slot.hasConnectionFailure(),
      slot.getLoadedGeneration(),
      generation,
    )
  ) {
    if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
    throw error;
  }
  const retrySoft =
    params.allowSoftRetry &&
    softRetriesUsed === 0 &&
    error instanceof LspError &&
    error.code === "source_changed" &&
    slot.isOnlySoftInvalidation(generation);
  await slot.disconnect("invalidated");
  signal.throwIfAborted();
  if (error instanceof Error && error.name === "TimeoutError")
    throw new LspError("timeout", "Language server request timed out.");
  if (retrySoft) {
    generation = await alignSoftGeneration(slot, generation, request, source, signal);
    return { generation, reused: false, softRetriesUsed: softRetriesUsed + 1, serverExitRetriesUsed };
  }
  if (
    !reused ||
    !params.allowServerExitRetry ||
    serverExitRetriesUsed > 0 ||
    !(error instanceof LspError && error.code === "server_exited")
  )
    throw error;
  reused = false;
  await validateSource(slot, request, source, generation, signal);
  return { generation, reused, softRetriesUsed, serverExitRetriesUsed: serverExitRetriesUsed + 1 };
}
