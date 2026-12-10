import { localTtftPreparationName, type LocalTtftRecord } from "@lcode/shared";

/** 数字白名单；原始 record/请求数据不得直接进入生产日志。 */
export function createLocalTtftSummary(record: LocalTtftRecord) {
  const reliable = record.timingReliable !== false && record.cliTimingReliable !== false;
  const aligned = reliable && record.quality === "complete";
  const send = record.details?.find((detail) => localTtftPreparationName(detail) === "http_send");
  const clickToHttpSendMs =
    aligned && send && send.start >= record.start
      ? Math.round(send.start - record.start)
      : undefined;
  return {
    observationId: record.observationId,
    commandId: record.commandId,
    requestId: record.requestId,
    kind: record.kind,
    outcome: record.outcome,
    quality: record.quality,
    visibility: record.visibility,
    sendMode: record.sendMode,
    totalMs: record.timingReliable !== false ? Math.round(record.end - record.start) : undefined,
    httpSendObserved: !!send,
    ...(clickToHttpSendMs === undefined
      ? {}
      : { clickToHttpSendMs, firstHttpRequestId: send?.requestId }),
    stages: (record.details ?? []).flatMap((detail) =>
      detail.end === undefined ||
      (detail.source === "cli"
        ? record.cliTimingReliable === false
        : record.timingReliable === false)
        ? []
        : [
            {
              stage: localTtftPreparationName(detail),
              durationMs: Math.round(detail.end - detail.start),
              requestId: detail.requestId,
              outcome: detail.outcome,
            },
          ],
    ),
  };
}
