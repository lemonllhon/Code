const MAX_IDENTIFIER_LENGTH = 255;
const MAX_PIP_SESSIONS = 256;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function identifier(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    value.trim() === value
    ? value
    : undefined;
}

function optionalSequence(value) {
  return value === undefined || (Number.isSafeInteger(value) && value >= 0);
}

function commonLifecycle(event, requiredTurnId = false) {
  const sessionId = identifier(event.sessionId);
  const turnId = event.turnId === undefined ? undefined : identifier(event.turnId);
  const eventId = event.eventId === undefined ? undefined : identifier(event.eventId);
  if (!sessionId || (requiredTurnId && !turnId) || !optionalSequence(event.sequenceNumber)) {
    return undefined;
  }
  if (event.turnId !== undefined && !turnId) return undefined;
  if (event.eventId !== undefined && !eventId) return undefined;
  return {
    ...event,
    sessionId,
    ...(turnId ? { turnId } : {}),
    ...(eventId ? { eventId } : {}),
  };
}

export function normalizePipSessionEvent(value) {
  if (!isRecord(value) || typeof value.kind !== "string") return undefined;
  switch (value.kind) {
    case "turn-started": {
      if (
        !hasExactKeys(value, new Set(["kind", "sessionId", "turnId", "sequenceNumber", "eventId"]))
      ) {
        return undefined;
      }
      return commonLifecycle(value, true);
    }
    case "focus-changed": {
      if (
        !hasExactKeys(
          value,
          new Set(["kind", "sessionId", "revision", "sourceWindowId", "sequenceNumber", "eventId"]),
        ) ||
        (value.sessionId !== null && !identifier(value.sessionId)) ||
        !Number.isSafeInteger(value.revision) ||
        value.revision < 0 ||
        !identifier(value.sourceWindowId) ||
        !optionalSequence(value.sequenceNumber) ||
        (value.eventId !== undefined && !identifier(value.eventId))
      ) {
        return undefined;
      }
      return {
        ...value,
        sessionId: value.sessionId === null ? null : identifier(value.sessionId),
        sourceWindowId: identifier(value.sourceWindowId),
        ...(value.eventId === undefined ? {} : { eventId: identifier(value.eventId) }),
      };
    }
    case "turn-ended":
    case "turn-completed":
    case "turn-failed": {
      if (
        !hasExactKeys(
          value,
          new Set(["kind", "sessionId", "turnId", "sequenceNumber", "eventId", "outcome"]),
        ) ||
        (value.outcome !== undefined && value.outcome !== "completed" && value.outcome !== "failed")
      ) {
        return undefined;
      }
      return commonLifecycle(value, true);
    }
    case "tool-scheduled":
    case "tool-started": {
      if (
        !hasExactKeys(
          value,
          new Set(["kind", "sessionId", "turnId", "sequenceNumber", "eventId", "toolCallId"]),
        ) ||
        !identifier(value.toolCallId)
      ) {
        return undefined;
      }
      return commonLifecycle(value, true);
    }
    case "session-closed": {
      if (
        !hasExactKeys(value, new Set(["kind", "sessionId", "turnId", "sequenceNumber", "eventId"]))
      ) {
        return undefined;
      }
      return commonLifecycle(value, false);
    }
    default:
      return undefined;
  }
}

export function normalizePipSessionSnapshot(value) {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, new Set(["turns", "focus"])) ||
    !Array.isArray(value.turns) ||
    value.turns.length > MAX_PIP_SESSIONS
  ) {
    return undefined;
  }
  const turns = [];
  const sessionIds = new Set();
  for (const candidate of value.turns) {
    const event = normalizePipSessionEvent(candidate);
    if (!event || event.kind !== "turn-started" || sessionIds.has(event.sessionId))
      return undefined;
    sessionIds.add(event.sessionId);
    turns.push(event);
  }
  const focus = value.focus === undefined ? undefined : normalizePipSessionEvent(value.focus);
  if (value.focus !== undefined && (!focus || focus.kind !== "focus-changed")) return undefined;
  return { turns, ...(focus ? { focus } : {}) };
}
