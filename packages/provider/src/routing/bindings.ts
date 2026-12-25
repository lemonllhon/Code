import type { RoutingCandidate, RoutingRequest } from "@lcode/shared/provider-routing";
import type { RoutingBinding } from "./planner.js";

const SOFT_BINDING_LIMIT = 4096;
export function stricterPortability(
  current: RoutingBinding["portability"],
  observed?: RoutingBinding["portability"],
) {
  if (current === "provider-session-bound" || observed === "provider-session-bound")
    return "provider-session-bound";
  if (current === "account-bound" || observed === "account-bound") return "account-bound";
  return current;
}
interface Entry {
  binding: RoutingBinding;
  valid: boolean;
  previous?: Entry;
}
interface Turn {
  entry: Entry;
  references: number;
  unsafeDispatches: number;
  unconfirmed: number;
  replaced?: Turn;
  accountRejected?: boolean;
}

/** 预留即锁定不可移植轮次；取消未派发引用时回滚，迟到旧轮终态不能覆盖新轮。 */
export class RoutingBindings {
  private readonly current = new Map<string, Entry>();
  private readonly turns = new Map<string, Turn>();
  private readonly latest = new Map<string, number>();
  private key(request: Pick<RoutingRequest, "scopeKey" | "turnId">) {
    return JSON.stringify([request.scopeKey, request.turnId]);
  }
  get(scopeKey: string, turnId?: string): RoutingBinding | undefined {
    return (
      (turnId !== undefined
        ? this.turns.get(this.key({ scopeKey, turnId }))?.entry.binding
        : undefined) ?? this.current.get(scopeKey)?.binding
    );
  }
  constraint(request: RoutingRequest, candidate: RoutingCandidate) {
    const prior = this.get(request.scopeKey, request.turnId);
    if (!prior || prior.routeId !== candidate.id || prior.generation !== candidate.generation)
      return;
    // TTL 只控制缓存收益。后续响应未带缓存头，不能解除已经确认的账号或服务端会话归属。
    if (
      prior.portability === "provider-session-bound" ||
      (request.turnId !== undefined &&
        prior.turnId === request.turnId &&
        prior.portability !== "portable")
    )
      return prior.portability;
    return;
  }
  canRebind(request: RoutingRequest, reason: string, previewRejection: boolean): boolean {
    const turn = this.turns.get(this.key(request));
    // 物理流关闭仍可能等待 SDK 的终态。未确认、并发或旧轮的结果都不能迁移给另一账号。
    return Boolean(
      turn &&
      turn.entry === this.current.get(request.scopeKey) &&
      turn.entry.binding.portability === "unknown" &&
      turn.references === (previewRejection ? 1 : 0) &&
      turn.unsafeDispatches > 0 &&
      turn.unconfirmed === (previewRejection ? 1 : 0) &&
      (reason === "quota-exhausted" ||
        (reason === "route-cooling" && (previewRejection || turn.accountRejected))),
    );
  }
  reserve(
    request: RoutingRequest,
    candidate: RoutingCandidate,
    sequence: number,
    initial: RoutingBinding,
  ) {
    const previousTurn = this.current.get(request.scopeKey)?.binding.turnId;
    if (previousTurn !== undefined && previousTurn !== request.turnId) {
      const previousKey = this.key({ scopeKey: request.scopeKey, turnId: previousTurn });
      if (this.turns.get(previousKey)?.references === 0) this.turns.delete(previousKey);
    }
    this.latest.set(request.scopeKey, sequence);
    const key = this.key(request);
    let turn: Turn | undefined;
    if (request.turnId !== undefined && initial.portability !== "portable") {
      turn = this.turns.get(key);
      if (
        !turn ||
        (request.accountQuotaPolicy === "rebind-if-exhausted" &&
          turn.entry.binding.routeId !== candidate.id)
      ) {
        turn = {
          entry: { binding: initial, valid: true, previous: this.current.get(request.scopeKey) },
          references: 0,
          unsafeDispatches: 0,
          unconfirmed: 0,
          replaced: turn,
        };
        this.turns.set(key, turn);
      }
      turn.references++;
      this.current.set(request.scopeKey, turn.entry);
    }
    let released = false;
    const rollback = () => {
      if (!turn) return;
      if (!turn.references && !turn.unsafeDispatches) {
        turn.entry.valid = false;
        if (this.current.get(request.scopeKey) === turn.entry) {
          let previous = turn.entry.previous;
          while (previous && !previous.valid) previous = previous.previous;
          if (previous) this.current.set(request.scopeKey, previous);
          else this.current.delete(request.scopeKey);
        }
        // 首个新账号预留在派发前撤销时，作用域和同轮索引必须同时恢复到原账号。
        if (this.turns.get(key) === turn) {
          if (turn.replaced && this.current.get(request.scopeKey) === turn.replaced.entry)
            this.turns.set(key, turn.replaced);
          else this.turns.delete(key);
        }
      }
    };
    const release = (cancelled: boolean) => {
      if (released) return;
      released = true;
      if (!turn) return;
      turn.references--;
      if (cancelled) rollback();
      if (
        !turn.references &&
        this.current.get(request.scopeKey) !== turn.entry &&
        this.turns.get(key) === turn
      )
        this.turns.delete(key);
    };
    const tighten = (observed?: RoutingBinding["portability"]) => {
      initial.portability = stricterPortability(initial.portability, observed);
      // 同一轮的并发响应可能乱序结束。强约束只能收紧当前账号，不能把旧轮重新设成 owner。
      if (turn && this.current.get(request.scopeKey) === turn.entry) {
        const active = turn.entry.binding;
        active.portability = stricterPortability(active.portability, initial.portability);
        initial.portability = stricterPortability(initial.portability, active.portability);
      }
    };
    const confirm = (binding: RoutingBinding) => {
      if (turn) turn.unconfirmed--;
      if (this.latest.get(request.scopeKey) !== sequence) return;
      if (turn) {
        binding.portability = stricterPortability(
          binding.portability,
          turn.entry.binding.portability,
        );
        turn.entry.binding = binding;
        turn.entry.previous = undefined;
        turn.replaced = undefined;
        this.current.set(request.scopeKey, turn.entry);
      } else this.current.set(request.scopeKey, { binding, valid: true });
    };
    return {
      tighten,
      dispatch: () => {
        if (turn) {
          turn.accountRejected = false;
          turn.unsafeDispatches++;
          turn.unconfirmed++;
        }
      },
      cancel: () => release(true),
      confirm,
      reject: () => {
        if (turn) {
          turn.unsafeDispatches--;
          turn.unconfirmed--;
          rollback();
        }
      },
      finish: (binding?: RoutingBinding, replaySafeFailure = false, accountFailover = false) => {
        if (turn && replaySafeFailure) {
          // 只有已验证备选且本次物理请求明确被拒绝才可移交，普通网络冷却不解锁。
          turn.accountRejected = accountFailover && turn.references === 1;
          turn.unsafeDispatches--;
          turn.unconfirmed--;
        }
        if (binding) confirm(binding);
        release(replaySafeFailure);
      },
    };
  }
  /** 可移植且 TTL 已过的闲置软绑定可以丢弃；硬绑定和活跃轮次不按容量清除。 */
  compact(now: number): void {
    if (this.current.size <= SOFT_BINDING_LIMIT) return;
    for (const [scope, entry] of this.current) {
      if (this.current.size <= SOFT_BINDING_LIMIT) break;
      if (entry.binding.portability !== "portable" || entry.binding.cacheUntil > now) continue;
      this.current.delete(scope);
      this.latest.delete(scope);
    }
  }
  clear(): void {
    this.current.clear();
    this.turns.clear();
    this.latest.clear();
  }
}
