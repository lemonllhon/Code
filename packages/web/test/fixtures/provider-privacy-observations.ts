import type { ProviderUsageSnapshot } from "@lcode/shared";

/** 合成安全计数；复现后到辅助请求和零/缺失观察，不包含敏感原文。 */
export function privacyObservationRequests(
  providerId: string,
  now: number,
  revision: number,
  unknownContext = false,
) {
  const privacy = (places: number, inputBytes = 130668, sentBytes = places ? 133124 : 130668) => ({
    revision: "a".repeat(64),
    maskedValues: places ? 2 : 0,
    maskedPlaces: places,
    maskingMs: 5.8,
    inputBytes,
    sentBytes,
  });
  const base = {
    sessionId: "fixture-protected-session",
    providerId,
    modelId: "fixture-flash",
    authChannelId: null,
    accountConnectionId: null,
    querySource: "main_turn",
    status: "completed" as const,
    durationMs: 2000,
    timeToFirstTokenMs: 100,
    totalTokens: 23000,
    inputTokens: 22000,
    outputTokens: 1000,
    retryCount: 0,
    errorCode: null,
    contextUsedTokens: 22135,
    contextWindowTokens: 1000000,
  };
  return [
    { id: "aux-prediction", querySource: "composer_prediction", privacy: privacy(0) },
    { id: "aux-title", querySource: "session_title", privacy: privacy(0) },
    {
      id: "protected-main",
      privacy: privacy(revision === 0 ? 58 : revision === 1 ? 73 : 0),
      contextPolicy: { thresholdTokens: 192000, workingTargetTokens: 192000 },
    },
    { id: "zero-main", privacy: privacy(0), contextUsedTokens: 0 },
    { id: "unknown-main", contextUsedTokens: null, contextWindowTokens: null },
    { id: "other-session", sessionId: "fixture-other-session", privacy: privacy(5, 2200, 1100) },
  ].map((row, index) => ({
    ...base,
    startedAt: now - (index + 1) * 1000,
    ...row,
    ...(unknownContext ? { contextUsedTokens: null, contextWindowTokens: null } : {}),
  })) satisfies ProviderUsageSnapshot["requests"];
}
