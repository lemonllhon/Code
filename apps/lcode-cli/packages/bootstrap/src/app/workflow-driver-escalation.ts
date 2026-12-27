// 工作流升级问答桥接。driver 持有等待答复的 actor，注册表按问题编号路由回答。
import { randomUUID } from "node:crypto";
import type {
  EscalateQuestionRequest,
  SessionId,
  WorkflowEscalateOutcome,
  WorkflowEscalatePort,
} from "@lcode/contracts";
import {
  refToString,
  WorkflowError,
  type ActorRef,
  type PersonaSpec,
  type RunEvent,
} from "@lcode/dynamic-workflow";
import {
  ESCALATION_BUDGET_EXHAUSTED,
  MAX_ESCALATIONS_PER_ASK,
  defer,
  effectiveActorName,
  normalizeEscalationContext,
} from "./workflow-driver-helpers.js";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

/** 会话表、问答映射和事件写入均由 driver 持有。 */
export interface EscalationHost {
  readonly deps: AgentRuntimeWorkflowDriverDeps;
  readonly sessions: ReadonlyMap<string, SessionState>;
  readonly qidToSession: Map<string, SessionState>;
  record(event: RunEvent): void;
}

/**
 * 结算一个停驻中的升级问答（run service 经注册表调进来）。与 {@link AgentRuntimeWorkflowDriver.respondToSubmit} 同族：
 * 解开 deferred，让 `escalate` 的工具结果变成这段答案，actor 的轮次就地继续。
 *
 * 返回 false 表示本 driver 没有这个 qid（run 不对，或它刚被 cancelAsk 撤下）。注册表在调用
 * 本方法之前已经把 qid 退场，所以这里不再回写注册表——两处各删一次会让「已回答」与
 * 「被撤下」这两个退场原因互相覆盖。
 */
export function respondToParkedEscalation(
  host: EscalationHost,
  qid: string,
  answer: string,
): boolean {
  const state = host.qidToSession.get(qid);
  if (state === undefined) return false;
  const deferred = state.pendingEscalations.get(qid);
  host.qidToSession.delete(qid);
  state.pendingEscalations.delete(qid);
  if (deferred === undefined) return false;
  try {
    host.record({ type: "escalation-resolved", qid, answer });
  } catch (error) {
    // 与 raise 路径**相反**的取舍，理由也相反：那里写不进去就没人看得见这个问题，停驻只会
    // 让 actor 永久阻塞，所以撤回并上抛；到了这里 actor 已经在等这段答案，为了一条观察事件
    // 把它继续挂着才是更坏的结果。记 warn，答案照送。
    host.deps.logger?.warn?.("Dynamic workflow escalation resolved event not journaled", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.escalation.resolved_journal_failed",
      module: "bootstrap.app",
      qid,
      runId: host.deps.runId ?? "run",
    });
  }
  deferred.resolve(answer);
  return true;
}

/**
 * 撤下某会话上所有停驻中的升级问答：deferred 拒绝（handler 不再悬挂），注册表条目退场
 * （之后对这些 qid 作答得到 `run_not_in_flight`）。
 *
 * 三个调用点覆盖了 ask 结束的全部异常路径：`cancelAsk`（引擎主动取消）、`onTurnRejected`
 * （turn 自己抛错——此时没有人再读工具结果了）、`startAsk`（同一会话上换了下一个 ask）。
 * 正常路径不需要它：停驻中的 escalate 会阻塞住 turn，ask 不可能在还欠着答案时结算。
 */
export function withdrawSessionEscalations(host: EscalationHost, state: SessionState): void {
  if (state.pendingEscalations.size === 0) return;
  const entries = [...state.pendingEscalations];
  state.pendingEscalations.clear();
  for (const [qid, deferred] of entries) {
    host.qidToSession.delete(qid);
    host.deps.escalationRegistry.withdraw(qid);
    deferred.reject(
      new WorkflowError("Cancelled", `Escalation ${qid} was cancelled along with its ask.`),
    );
  }
  // 暂停单个 ask 时 run 仍在运行，不能等 run-settled 清除待答卡片。先撤下全部登记，
  // 再逐题落库并广播，避免事件回调重入时另一个已取消的问题仍可被认领。
  for (const [qid] of entries) {
    try {
      host.record({ type: "escalation-withdrawn", qid });
    } catch (error) {
      // 单条观察事件失败不能打断取消流程或阻止其余题目退场。
      host.deps.logger?.warn?.("Dynamic workflow escalation withdrawal not journaled", {
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "dynamic_workflow.escalation.withdrawn_journal_failed",
        module: "bootstrap.app",
        qid,
        runId: host.deps.runId ?? "run",
      });
    }
  }
}

/**
 * 造一个会话级升级端口：`escalate` handler mid-turn 调用它并阻塞等主代理作答。
 *
 * 与 {@link AgentRuntimeWorkflowDriver.makeSubmitPort} 逐条对称，唯二的不同都源于对端不是引擎而是主代理：
 *   1. **不上报 sink**。引擎核心零改动——升级全程发生在 driver 执行 ask 的边界内（与
 *      repair / nudge 轮次同层），零 I/O 状态机不感知它。事件走的是 journal + emit 两条轨。
 *   2. **停驻项可以有多个**（键 = qid），因为一轮里模型可以并行发出几个 escalate 调用。
 *
 * 两条早退都返回**普通工具结果**而不是抛错：预算耗尽时抛错只会让模型把它
 * 当成可重试的故障，反复撞同一堵墙——而这个特性存在的理由正是消灭那种空转。
 */
export function makeSessionEscalatePort(
  host: EscalationHost,
  sessionId: SessionId,
  actor: ActorRef,
  persona: PersonaSpec,
): WorkflowEscalatePort {
  const actorName = effectiveActorName(persona);
  return {
    escalate: (request: EscalateQuestionRequest): Promise<WorkflowEscalateOutcome> => {
      const state = host.sessions.get(sessionId);
      // 取消和提交后 currentInstance 仍在，迟到的并行工具调用不能重新登记无人等待的问题。
      if (!state?.currentInstance || state.cancelled || state.accepted) {
        // 无在飞 ask：问题无处停驻。不停驻、不悬挂（与 submit 的同名守卫同一条论证）。
        return Promise.resolve({
          kind: "refused",
          reason: "no_active_ask",
          message:
            "No ask is in flight, so there is nowhere to park this question and nobody " +
            "would answer it. Escalate only while working on an ask.",
        });
      }
      if (state.escalationsUsed >= MAX_ESCALATIONS_PER_ASK) {
        // per-ask 上限（nudge 预算同族）：第 4 次起短路，绝不停驻。
        return Promise.resolve({
          kind: "refused",
          reason: "budget_exhausted",
          message: ESCALATION_BUDGET_EXHAUSTED,
        });
      }
      // 同一 run 可以在新进程中重新提问。独立编号让迟到的旧回答只能命中原问题。
      const qid = `dwfq-${randomUUID()}`;
      const deferred = defer<string>();
      const context = normalizeEscalationContext(request.context);
      // 时钟**只读一次**，事件与停驻记录共用：两处各调一次 Date.now() 会让同一个问题在事件轨
      // 与快照上带着相差几毫秒的两个提问时刻，而下游要拿它算「等了多久」。
      const askedAt = Date.now();
      // 实时事件和注册表快照必须携带同一组选项，避免重连后待答卡片只剩文字。
      const details = {
        ...(actorName === undefined ? {} : { actorName }),
        question: request.question,
        ...(request.options === undefined ? {} : { options: request.options }),
        ...(context === undefined ? {} : { context }),
        askedAt,
      };
      host.deps.escalationRegistry.park(
        {
          qid,
          runId: host.deps.runId ?? "run",
          actor: refToString(actor),
          ...details,
        },
        (answer) => {
          respondToParkedEscalation(host, qid, answer);
        },
      );
      state.escalationsUsed++;
      state.pendingEscalations.set(qid, deferred);
      host.qidToSession.set(qid, state);
      try {
        host.record({
          type: "escalation-raised",
          qid,
          actor,
          ...details,
        });
      } catch (error) {
        // journal 写不进去就没有 durable 的问答记录，而停驻会让 actor 无限期阻塞在一个
        // 谁也看不见的问题上。撤回登记并把错误交给 handler，比悄悄停驻诚实。
        state.pendingEscalations.delete(qid);
        host.qidToSession.delete(qid);
        host.deps.escalationRegistry.withdraw(qid);
        throw error;
      }
      return deferred.promise.then((answer) => ({ kind: "answered", answer, qid }) as const);
    },
  };
}
