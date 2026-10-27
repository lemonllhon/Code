type Phase = "client_ready" | "command_ready" | "browser_context";
interface PreparationRecord extends Partial<Record<Phase, number>> {
  totalMs: number;
  outcome: "completed" | "failed";
}
const noop = { mark(_phase: Phase) {}, finish(_outcome: PreparationRecord["outcome"]) {} };

/** Host 只计本进程区间；不把 ACK 等待或未校准的 UI/CLI 时钟当作本地准备。 */
export function createAgentPreparationTiming(
  enabled: boolean,
  publish: (record: PreparationRecord) => void,
  now = () => performance.now(),
) {
  if (!enabled) return noop;
  const start = now();
  let cursor = start;
  let phase: Phase = "client_ready";
  let finished = false;
  const durations: Partial<Record<Phase, number>> = {};
  const mark = (name: Phase) => {
    if (finished) return;
    const at = now();
    durations[name] = Math.max(0, at - cursor);
    cursor = at;
    phase = name === "client_ready" ? "command_ready" : "browser_context";
  };
  return {
    mark,
    finish(outcome: PreparationRecord["outcome"]) {
      if (finished) return;
      mark(phase);
      finished = true;
      const record = { outcome, totalMs: Math.max(0, cursor - start), ...durations };
      if (!Object.values(durations).every(Number.isFinite) || !Number.isFinite(record.totalMs))
        return;
      try {
        publish(record);
      } catch {
        /* 观测出口不能改变原发送或异常。 */
      }
    },
  };
}
