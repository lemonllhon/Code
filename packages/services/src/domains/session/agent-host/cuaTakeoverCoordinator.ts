import { Emitter, type Event } from "@lcode/rpc";
import { isRemoteWorkspaceIdentity, type LCodeComputerUseOperationEvent } from "@lcode/shared";
import {
  commandPayloadSchemas,
  type CommandAck,
  type CommandEnvelope,
  type CuaTakeoverPhase,
  type CuaTakeoverSource,
  type CuaTakeoverState,
} from "@lcode/shared/lcode-protocol-v4";

export function assertLocalCuaTakeoverAllowed(params: {
  clientMode: string;
  remoteSessionId?: string;
  workspaceIdentity?: string;
}): void {
  if (
    params.clientMode !== "desktop-continuous" ||
    params.remoteSessionId ||
    isRemoteWorkspaceIdentity(params.workspaceIdentity ?? "")
  ) {
    throw new Error("fault.command.cuaLocalOnly");
  }
}

const MAX_RETAINED_ENTRIES = 256;

interface TakeoverRecord {
  key: string;
  workspaceKey: string;
  sessionId: string;
  turnId: string;
  toolCallId?: string;
  state: CuaTakeoverPhase;
  source: CuaTakeoverSource;
  revisionAtDecision: number;
  reasonCode?: string;
  inFlight?: Promise<SettledTakeover>;
}

interface SettledTakeover {
  outcome: "released" | "unknown" | "stale";
  revisionAtDecision: number;
  reasonCode?: string;
  message?: string;
}

export function inferTakeoverSource(clientId: string): CuaTakeoverSource {
  if (clientId.startsWith("desktop-assistant-disconnect")) return "assistant-disconnect";
  if (clientId.startsWith("desktop-assistant")) return "desktop-assistant";
  return "main-ui";
}

function extractReasonCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "reasonCode" in error &&
    typeof (error as { reasonCode?: unknown }).reasonCode === "string"
  ) {
    return (error as { reasonCode: string }).reasonCode;
  }
  return "fault.command.cuaReleaseUnconfirmed";
}

function toCommandAck(commandId: string, settled: SettledTakeover): CommandAck {
  if (settled.outcome === "released") {
    return {
      commandId,
      status: "accepted",
      revisionAtDecision: settled.revisionAtDecision,
    };
  }
  return {
    commandId,
    status: settled.outcome === "stale" ? "rejected" : "failed",
    reasonCode:
      settled.reasonCode ??
      (settled.outcome === "stale"
        ? "fault.command.cuaStaleTurn"
        : "fault.command.cuaReleaseUnconfirmed"),
    ...(settled.message ? { message: settled.message } : {}),
    revisionAtDecision: settled.revisionAtDecision,
  };
}

/**
 * Host 级多入口 CUA 接管单飞协调器与回执广播器。
 *
 * - 按 `(workspaceKey, sessionId, expectedTurnId)` 合并主会话与桌面助手的并发接管，
 *   确保同一轮最多向 CLI 派发一次 `takeOverComputerUse`。
 * - 任一入口落入 `unknown`（释放未确认）后停止重复派发，向双方同步同一未确认状态。
 * - 跟踪每会话当前活动 turnId，确保旧轮迟到回执永不覆盖新轮状态。
 */
export function createCuaTakeoverCoordinator() {
  const emitter = new Emitter<CuaTakeoverState>();
  const entries = new Map<string, TakeoverRecord>();
  const entryOrder: string[] = [];
  const currentTurnBySession = new Map<string, string>();
  const activeToolCallByTurn = new Map<string, string>();
  let seq = 0;
  let disposed = false;

  const sessionKeyFor = (workspaceKey: string, sessionId: string) =>
    `${workspaceKey}\0${sessionId}`;
  const turnKeyFor = (workspaceKey: string, sessionId: string, turnId: string) =>
    `${workspaceKey}\0${sessionId}\0${turnId}`;

  function pruneOldEntries(): void {
    while (entryOrder.length > MAX_RETAINED_ENTRIES) {
      const oldest = entryOrder.shift();
      if (!oldest) continue;
      const candidate = entries.get(oldest);
      if (candidate && !candidate.inFlight) {
        entries.delete(oldest);
      }
    }
  }

  function isSupersededByNewerTurn(
    workspaceKey: string,
    sessionId: string,
    turnId: string,
  ): boolean {
    const activeTurn = currentTurnBySession.get(sessionKeyFor(workspaceKey, sessionId));
    return activeTurn !== undefined && activeTurn !== turnId;
  }

  function emitState(record: TakeoverRecord): void {
    if (disposed || isSupersededByNewerTurn(record.workspaceKey, record.sessionId, record.turnId)) {
      return;
    }
    seq += 1;
    emitter.fire({
      schemaVersion: 1,
      workspaceKey: record.workspaceKey,
      sessionId: record.sessionId,
      turnId: record.turnId,
      ...(record.toolCallId ? { toolCallId: record.toolCallId } : {}),
      state: record.state,
      source: record.source,
      seq,
      ...(record.reasonCode ? { reasonCode: record.reasonCode } : {}),
      occurredAt: Date.now(),
    });
  }

  function settleFromAck(ack: CommandAck): SettledTakeover {
    if (ack.status === "accepted" || ack.status === "duplicate") {
      return { outcome: "released", revisionAtDecision: ack.revisionAtDecision };
    }
    if (ack.reasonCode === "fault.command.cuaStaleTurn") {
      return {
        outcome: "stale",
        revisionAtDecision: ack.revisionAtDecision,
        reasonCode: ack.reasonCode,
        ...(ack.message ? { message: ack.message } : {}),
      };
    }
    return {
      outcome: "unknown",
      revisionAtDecision: ack.revisionAtDecision,
      reasonCode: ack.reasonCode ?? "fault.command.cuaReleaseUnconfirmed",
      ...(ack.message ? { message: ack.message } : {}),
    };
  }

  async function runCommand(params: {
    workspaceKey: string;
    envelope: CommandEnvelope;
    source?: CuaTakeoverSource;
    dispatch: () => Promise<CommandAck>;
  }): Promise<CommandAck> {
    const sessionId = params.envelope.sessionId;
    if (!sessionId) {
      return {
        commandId: params.envelope.commandId,
        status: "rejected",
        reasonCode: "fault.command.cuaStaleTurn",
        revisionAtDecision: params.envelope.baseRevision ?? 0,
      };
    }
    const { expectedTurnId } = commandPayloadSchemas.takeOverComputerUse.parse(
      params.envelope.payload,
    );
    const key = turnKeyFor(params.workspaceKey, sessionId, expectedTurnId);
    const existing = entries.get(key);
    if (existing) {
      if (existing.inFlight) {
        const settled = await existing.inFlight;
        return toCommandAck(params.envelope.commandId, settled);
      }
      if (existing.state === "released") {
        return toCommandAck(params.envelope.commandId, {
          outcome: "released",
          revisionAtDecision: existing.revisionAtDecision,
        });
      }
      // 同一轮已落入 unknown（释放未确认）时禁止重复向 CLI/Helper 派发。
      return toCommandAck(params.envelope.commandId, {
        outcome: "unknown",
        revisionAtDecision: existing.revisionAtDecision,
        reasonCode: existing.reasonCode ?? "fault.command.cuaReleaseUnconfirmed",
      });
    }

    if (isSupersededByNewerTurn(params.workspaceKey, sessionId, expectedTurnId)) {
      return toCommandAck(params.envelope.commandId, {
        outcome: "stale",
        revisionAtDecision: params.envelope.baseRevision ?? 0,
        reasonCode: "fault.command.cuaStaleTurn",
      });
    }

    const source = params.source ?? inferTakeoverSource(params.envelope.clientId);
    const record: TakeoverRecord = {
      key,
      workspaceKey: params.workspaceKey,
      sessionId,
      turnId: expectedTurnId,
      toolCallId: activeToolCallByTurn.get(key),
      state: "stopping",
      source,
      revisionAtDecision: params.envelope.baseRevision ?? 0,
    };
    entries.set(key, record);
    entryOrder.push(key);
    pruneOldEntries();
    emitState(record);

    const flight = (async (): Promise<SettledTakeover> => {
      try {
        const ack = await params.dispatch();
        return settleFromAck(ack);
      } catch (error) {
        const reasonCode = extractReasonCode(error);
        const message = error instanceof Error ? error.message : String(error);
        if (reasonCode === "fault.command.cuaStaleTurn") {
          return {
            outcome: "stale",
            revisionAtDecision: record.revisionAtDecision,
            reasonCode,
            message,
          };
        }
        return {
          outcome: "unknown",
          revisionAtDecision: record.revisionAtDecision,
          reasonCode,
          message,
        };
      }
    })();

    record.inFlight = flight;
    const settled = await flight;
    record.inFlight = undefined;
    record.revisionAtDecision = settled.revisionAtDecision;

    if (settled.outcome === "stale") {
      // 过期的非活动轮次不是有效接管事实，不留存在协调表，也不广播覆盖当前状态。
      if (entries.get(key) === record) entries.delete(key);
      return toCommandAck(params.envelope.commandId, settled);
    }

    record.state = settled.outcome === "released" ? "released" : "unknown";
    record.reasonCode = settled.reasonCode;
    emitState(record);
    return toCommandAck(params.envelope.commandId, settled);
  }

  function onOperationEvent(workspaceKey: string, event: LCodeComputerUseOperationEvent): void {
    const sessionKey = sessionKeyFor(workspaceKey, event.sessionId);
    if (event.kind === "turn-started" && event.turnId) {
      currentTurnBySession.set(sessionKey, event.turnId);
      return;
    }
    if (event.kind === "session-closed") {
      currentTurnBySession.delete(sessionKey);
      return;
    }
    if (event.kind === "tool-started" && event.turnId && event.toolCallId) {
      activeToolCallByTurn.set(
        turnKeyFor(workspaceKey, event.sessionId, event.turnId),
        event.toolCallId,
      );
    }
  }

  function clearWorkspaceKey(workspaceKey: string): void {
    const prefix = `${workspaceKey}\0`;
    for (const key of currentTurnBySession.keys()) {
      if (key.startsWith(prefix)) currentTurnBySession.delete(key);
    }
    for (const key of activeToolCallByTurn.keys()) {
      if (key.startsWith(prefix)) activeToolCallByTurn.delete(key);
    }
    for (const [key, record] of entries) {
      if (key.startsWith(prefix) && !record.inFlight) entries.delete(key);
    }
  }

  function getState(
    workspaceKey: string,
    sessionId: string,
    turnId: string,
  ): CuaTakeoverPhase | null {
    return entries.get(turnKeyFor(workspaceKey, sessionId, turnId))?.state ?? null;
  }

  async function dispatchCommand(params: {
    workspaceKey: string;
    clientMode: string;
    target: {
      envelope: CommandEnvelope;
      remoteSessionId?: string;
      workspaceIdentity?: string;
    };
    dispatch: () => Promise<CommandAck>;
  }): Promise<CommandAck> {
    if (params.target.envelope.type !== "takeOverComputerUse") {
      return params.dispatch();
    }
    assertLocalCuaTakeoverAllowed({
      clientMode: params.clientMode,
      remoteSessionId: params.target.remoteSessionId,
      workspaceIdentity: params.target.workspaceIdentity,
    });
    return runCommand({
      workspaceKey: params.workspaceKey,
      envelope: params.target.envelope,
      dispatch: params.dispatch,
    });
  }

  return {
    onDidChange: emitter.event as Event<CuaTakeoverState>,
    runCommand,
    dispatchCommand,
    onOperationEvent,
    clearWorkspaceKey,
    getState,
    dispose(): void {
      disposed = true;
      entries.clear();
      entryOrder.length = 0;
      currentTurnBySession.clear();
      activeToolCallByTurn.clear();
      emitter.dispose();
    },
  };
}
