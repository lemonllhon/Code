import { enumerateCandidates, evaluate, profiles } from "./model.js";

type Event = "goalVerifyStart" | "pauseGoal" | "resumeGoal" | "goalVerifyPass";
type Guard = "guarded" | "withoutRevision";

interface State {
  readonly status: "active" | "paused" | "complete";
  readonly revision: number;
  readonly pendingRevision: number | null;
}

interface Step {
  readonly event: Event;
  readonly before: State;
  readonly after: State;
}

interface Result {
  readonly exhausted: boolean;
  readonly states: number;
  readonly transitions: number;
  readonly accepted: number;
  readonly rejectedStale: number;
  readonly counterexample: readonly Step[] | null;
}

// 从已有行为枚举器取同一对触发事件，只细化提交时的目标状态，不另建用户操作表。
function verificationEvents() {
  const ready = profiles.find((profile) => profile.id === "completed")?.context;
  if (!ready) throw new Error("Missing completed-turn model profile");
  const start = enumerateCandidates(ready).find((item) => item.id === "goalVerifyStart");
  if (!start) throw new Error("Missing goal verification candidate");
  const pending = evaluate(ready, start).next;
  if (!pending || pending.runPhase !== "goalVerifying") throw new Error("Recheck goal start");
  const pass = enumerateCandidates(pending).find((item) => item.id === "goalVerifyPass");
  if (!pass || evaluate(pending, pass).next?.goal !== "verified") {
    throw new Error("Recheck goal completion");
  }
  return { start: "goalVerifyStart", pass: "goalVerifyPass" } as const;
}

function successors(before: State, guard: Guard, events: ReturnType<typeof verificationEvents>) {
  const edges: Step[] = [];
  const add = (event: Event, after: State) => edges.push({ event, before, after });
  const { status, revision, pendingRevision } = before;
  if (status === "active") {
    if (pendingRevision === null) add(events.start, { ...before, pendingRevision: revision });
    add("pauseGoal", { ...before, status: "paused", revision: revision + 1 });
  }
  if (status === "paused")
    add("resumeGoal", { ...before, status: "active", revision: revision + 1 });
  if (pendingRevision !== null) {
    const accept =
      status === "active" && (guard === "withoutRevision" || pendingRevision === revision);
    add(
      events.pass,
      accept
        ? { status: "complete", revision: revision + 1, pendingRevision: null }
        : { ...before, pendingRevision: null },
    );
  }
  return edges;
}

// 自增版本不会复用，且所有后继只比较是否相等。按相等关系合并，保留首条最短路径上的原值。
function stateKey(state: State): string {
  const pending =
    state.pendingRevision === null
      ? "none"
      : state.pendingRevision === state.revision
        ? "current"
        : "stale";
  return state.status + "/" + pending;
}

export function checkGoalRevision(guard: Guard): Result {
  const events = verificationEvents();
  const initial: State = { status: "active", revision: 0, pendingRevision: null };
  const seen = new Set([stateKey(initial)]);
  const queue: { state: State; path: Step[] }[] = [{ state: initial, path: [] }];
  const stats = { transitions: 0, accepted: 0, rejectedStale: 0 };
  for (const { state, path } of queue) {
    for (const edge of successors(state, guard, events)) {
      stats.transitions++;
      if (edge.event === events.pass) {
        const stale = state.pendingRevision !== state.revision;
        if (edge.after.status === "complete") {
          stats.accepted++;
          // 合并前检查边。过期提交和新提交可能指向同一个已完成节点。
          if (state.status !== "active" || stale) {
            return {
              ...stats,
              exhausted: false,
              states: seen.size,
              counterexample: [...path, edge],
            };
          }
        } else if (stale && state.status === "active") {
          stats.rejectedStale++;
        }
      }
      const key = stateKey(edge.after);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ state: edge.after, path: [...path, edge] });
    }
  }
  return { ...stats, exhausted: true, states: seen.size, counterexample: null };
}
