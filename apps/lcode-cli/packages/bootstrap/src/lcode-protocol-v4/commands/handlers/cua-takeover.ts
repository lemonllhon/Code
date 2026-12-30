import { cuaTurnGate } from "@lcode/core";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import { commandPayloadSchemas, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";

export async function takeOverComputerUse(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<undefined> {
  const { expectedTurnId } = commandPayloadSchemas.takeOverComputerUse.parse(envelope.payload);
  const record = requireRecord(host, envelope.sessionId);
  const sessionId = envelope.sessionId!;
  const workspace = record.workspace;
  const current = () =>
    host.getRecord(sessionId) === record && host.getActiveCuaTurn?.(sessionId) === expectedTurnId;
  if (
    !record.activeAbortController ||
    record.parentSessionId ||
    workspace.remoteSessionId ||
    isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "") ||
    !current()
  ) {
    throw Object.assign(new Error("No active local Computer Use turn"), {
      reasonCode: "fault.command.cuaStaleTurn",
    });
  }
  const released = await cuaTurnGate.takeOver({
    sessionId,
    turnId: expectedTurnId,
    workingDirectory: workspace.workspacePath,
    workspaceIdentity: workspace.workspaceIdentity,
  });
  if (!released || !current())
    throw Object.assign(new Error("Computer Use release unconfirmed"), {
      reasonCode: "fault.command.cuaReleaseUnconfirmed",
    });
  return undefined;
}
