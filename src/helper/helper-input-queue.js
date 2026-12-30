import { CuaHelperError } from "../broker/broker-protocol.js";
import { InputReleaseError } from "./producer/producer-errors.js";
import { parseContext, parseParams } from "./producer/producer-params.js";

function releaseOutcome(promise) {
  // 普通取消后 stop 可以成功；原生释放失败必须穿过同会话的等待链，不能使串行队列失效。
  return promise.then(
    () => undefined,
    (error) => (error instanceof InputReleaseError ? error : undefined),
  );
}

function interrupted(signal, sent = false) {
  const timedOut = signal.reason?.name === "TimeoutError";
  return new CuaHelperError(
    timedOut ? "Computer Use action expired." : "Computer Use action stopped.",
    {
      code: timedOut ? "timeout" : "controller_busy",
      possiblySent: sent,
      retryable: false,
    },
  );
}

function deadlineFor({ method, input, deadlineAtMs }) {
  if (deadlineAtMs !== undefined && !Number.isSafeInteger(deadlineAtMs)) {
    throw new CuaHelperError("Invalid action deadline.", { code: "invalid_request" });
  }
  const now = Date.now();
  // 旧客户端普通调用仅等待 5 秒。长按必须由协商后的客户端显式提供较长截止时间。
  const standard = method === "get_app_state" ? 30_000 : 5_000;
  const maximum = method === "key" ? 65_000 : standard;
  const end = Math.min(deadlineAtMs ?? now + standard, now + maximum);
  if (
    end <= now ||
    (method === "key" && input?.hold_seconds * (input?.repeat ?? 1) * 1000 >= end - now)
  ) {
    throw new CuaHelperError("Insufficient time for Computer Use action.", {
      code: "timeout",
      possiblySent: false,
      retryable: false,
    });
  }
  return end;
}

// 操作仍然只有一条串行执行链。原先 stop 也排在长按后，用户停止后依然会按下第二次。
// 每个请求在入队时就登记，取消直接标记同一会话的已登记操作，只等待它自己的输入释放。
export function createHelperInputQueue(withDeviceLease) {
  let tail = Promise.resolve();
  const tickets = new Set();
  const barriers = new Map();
  // 接管回执不能只依赖瞬时队列。连接提前断开时，释放失败可能早于用户接管到达。
  const takeovers = new Map();
  const failedReleases = new Map();
  const latestTurn = new Map();
  const turnKey = (key, context) => JSON.stringify([key, context.turnId ?? null]);
  const stopped = () =>
    new CuaHelperError("Computer Use turn was taken over.", {
      code: "controller_busy",
      possiblySent: false,
      retryable: false,
    });
  let disposed = false;

  function enqueue(params, connection, work) {
    const { key } = parseContext(params.context);
    const deadlineAtMs = deadlineFor(params);
    const controller = new AbortController();
    const signal = connection
      ? AbortSignal.any([connection, controller.signal])
      : controller.signal;
    const turn = turnKey(key, params.context);
    if (takeovers.has(turn)) throw stopped();
    latestTurn.set(key, turn);
    const ticket = { key, turn, controller };
    tickets.add(ticket);
    const timer = setTimeout(
      () => controller.abort(new DOMException("Expired", "TimeoutError")),
      deadlineAtMs - Date.now(),
    );
    const barrier = barriers.get(key);
    const completion = Promise.withResolvers();
    const cancelQueued = () => completion.reject(interrupted(signal));
    signal.addEventListener("abort", cancelQueued, { once: true });
    if (signal.aborted) cancelQueued();
    tail = tail
      .then(async () => {
        await barrier;
        signal.removeEventListener("abort", cancelQueued);
        if (signal.aborted || disposed) throw interrupted(signal);
        // 排队也计入预算，若余量不足不能先按下按键再等待定时器中断。
        deadlineFor({ ...params, deadlineAtMs });
        ticket.running = true;
        const execute = async () => {
          // 获取设备锁期间可能已经接管或耗尽按键预算，必须在派发前复核。
          if (signal.aborted || disposed) throw interrupted(signal);
          deadlineFor({ ...params, deadlineAtMs });
          const result = await work({ signal, deadlineAtMs });
          if (signal.aborted) throw interrupted(signal, true);
          return result;
        };
        // 名称查找可能透明启动应用。只有已钉住目标的观察和纯枚举可以绕过设备锁。
        const ref = params.input?.app_ref;
        const readOnly =
          params.method === "list_apps" ||
          params.method === "list_windows" ||
          (params.method === "get_app_state" &&
            (ref?.pid !== undefined || ref?.window_id !== undefined));
        return withDeviceLease && !readOnly ? withDeviceLease(execute) : execute();
      })
      .then(completion.resolve, completion.reject);
    ticket.done = releaseOutcome(completion.promise)
      .then((failure) => {
        if (failure) failedReleases.set(turn, failure);
        return failure;
      })
      .finally(() => {
        signal.removeEventListener("abort", cancelQueued);
        clearTimeout(timer);
        tickets.delete(ticket);
      });
    return completion.promise;
  }

  function interrupt(context, finish, stopParams) {
    const { key } = parseContext(context);
    if (stopParams) parseParams("stop_computer_control", stopParams.input);
    const turn = turnKey(key, context);
    const takeover = stopParams?.takeover === true;
    if (takeover) {
      if (
        typeof context.turnId !== "string" ||
        !context.turnId.trim() ||
        context.turnId.trim() !== context.turnId ||
        context.turnId.length > 256 ||
        context.runtimeScope !== "main" ||
        context.remoteSessionId != null ||
        context.clientMode !== "desktop-continuous" ||
        context.deliveryKind !== "desktop-continuous"
      ) {
        throw new CuaHelperError("Invalid local takeover scope.", { code: "invalid_request" });
      }
      if (takeovers.has(turn)) return takeovers.get(turn);
    } else if (stopParams && takeovers.has(turn)) {
      throw stopped();
    }
    // 迟到的旧轮请求只能阻断本轮，不能让 stop 清掉新轮次刚拿到的快照。
    const stale = takeover && latestTurn.has(key) && latestTurn.get(key) !== turn;
    const waits = [barriers.get(key)];
    for (const ticket of tickets) {
      if (ticket.key !== key || (takeover && ticket.turn !== turn)) continue;
      ticket.controller.abort();
      if (ticket.running) waits.push(ticket.done);
    }
    const result = Promise.all(waits).then(async (outcomes) => {
      const releaseError =
        outcomes.find((error) => error instanceof InputReleaseError) ??
        (takeover ? failedReleases.get(turn) : undefined);
      if (stale) throw releaseError ?? stopped();
      // 即使清理键鼠失败，也要让 producer 清掉快照和会话绑定。
      let response;
      try {
        response = await finish();
      } catch (error) {
        throw releaseError ?? error;
      }
      if (releaseError) throw releaseError;
      return response;
    });
    if (takeover) takeovers.set(turn, result);
    if (!stopParams) latestTurn.delete(key);
    const barrier = releaseOutcome(result).finally(() => {
      if (barriers.get(key) === barrier) barriers.delete(key);
    });
    barriers.set(key, barrier);
    return result;
  }

  return {
    enqueue,
    interrupt,
    async dispose() {
      disposed = true;
      for (const ticket of tickets) ticket.controller.abort();
      await Promise.all([tail, ...barriers.values()]);
    },
  };
}
