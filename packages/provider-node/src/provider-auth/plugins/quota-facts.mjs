import { count, endpoint, extract, patches } from "./quota-fact-rules.mjs";
import {
  quotaComponentEndpoint,
  quotaComponentOutcome,
  quotaComponentsFailed,
} from "./quota-component-facts.mjs";

const channels = new Set([
  "factory",
  "cline",
  "cursor",
  "mimo-app",
  "minimax-code",
  "minimax-code-global",
  "grok",
  "kiro",
  "workbuddy",
  "workbuddy-ai",
  "bigmodel",
  "zai",
  "trae-cn",
  "trae-global",
]);
const numeric = ["used", "amount", "limit", "balance", "unlimited", "unit"];

/** One quota operation owns these facts; no account/global observation cache exists. */
export function createQuotaFacts(channel, signal) {
  if (!channels.has(channel)) return null;
  const observed = new Map(),
    latest = new Map(),
    outcomes = new Map();
  let closed = false,
    sequence = 0,
    unreadable = false;
  const live = () => !closed && !signal?.aborted;
  const failed = (component) => {
    if (
      component &&
      live() &&
      !(component.key === "cline-balance" && outcomes.get(component.key)?.outcome === "ok")
    )
      outcomes.set(component.key, { outcome: "failed" });
  };
  return {
    reject(input) {
      // fetch 被拒绝时没有 Response；只记固定组件失败，不保留错误、URL 或凭据。
      failed(quotaComponentEndpoint(channel, input));
    },
    observe(input, response) {
      const component = quotaComponentEndpoint(channel, input);
      if (!component || !live()) return response;
      const key = endpoint(channel, input);
      if (!response.ok) {
        // Cline 明确约定 404 是没有 Pass，不能把可选套餐缺席变成可恢复故障。
        if (component.key === "cline" && response.status === 404)
          outcomes.set(component.key, { outcome: "absent" });
        else failed(component);
        return response;
      }
      const id = ++sequence;
      if (key) latest.set(key, id);
      const remember = (value) => {
        if (!live()) return;
        const state = quotaComponentOutcome(component, value);
        if (state.outcome === "failed") failed(component);
        else if (state.outcome !== "candidate") outcomes.set(component.key, state);
        if (key && state.outcome === "ok" && latest.get(key) === id)
          observed.set(key, extract(key, value));
      };
      const decorate = (res) => {
        // 固定插件的有界读取也消费原 body；观察同一 reader，不能 tee 出第二份无界缓冲。
        if (res.body) {
          const getReader = res.body.getReader.bind(res.body);
          res.body.getReader = (...args) => {
            const reader = getReader(...args),
              read = reader.read.bind(reader);
            const cancel = reader.cancel.bind(reader),
              release = reader.releaseLock.bind(reader);
            const decoder = new TextDecoder();
            let bytes = 0,
              body = "",
              overflow = false,
              settled = false;
            const incomplete = () => {
              if (!settled) failed(component);
              settled = true;
              body = "";
            };
            reader.cancel = (...input) => {
              incomplete();
              return cancel(...input);
            };
            reader.releaseLock = () => {
              incomplete();
              return release();
            };
            reader.read = async (...input) => {
              try {
                const part = await read(...input);
                if (!live() || overflow || settled) return part;
                if (part.done) {
                  try {
                    remember(JSON.parse(body + decoder.decode()));
                  } catch {
                    failed(component);
                  }
                  settled = true;
                  body = "";
                } else {
                  bytes += part.value.byteLength;
                  if (bytes > 2 * 1024 * 1024) {
                    overflow = true;
                    body = "";
                    if (key) unreadable = true;
                    failed(component);
                  } else body += decoder.decode(part.value, { stream: true });
                }
                return part;
              } catch (error) {
                incomplete();
                throw error;
              }
            };
            return reader;
          };
        }
        const text = res.text.bind(res),
          json = res.json.bind(res),
          clone = res.clone.bind(res);
        // 观察插件已读取的正文，避免 clone/tee 额外缓冲或改变取消顺序；只保留数字投影。
        res.text = async () => {
          try {
            const body = await text();
            if (body.length > 2 * 1024 * 1024) {
              if (key) unreadable = true;
              failed(component);
            } else {
              try {
                remember(JSON.parse(body));
              } catch {
                failed(component);
              }
            }
            return body;
          } catch (error) {
            failed(component);
            throw error;
          }
        };
        res.json = async () => {
          try {
            const body = await json();
            remember(body);
            return body;
          } catch (error) {
            failed(component);
            throw error;
          }
        };
        res.clone = () => decorate(clone());
        return res;
      };
      return decorate(response);
    },
    apply(result) {
      closed = true;
      if (!result || signal?.aborted) return result;
      const componentFailure = quotaComponentsFailed(outcomes, result);
      outcomes.clear();
      if (!Array.isArray(result.windows)) {
        observed.clear();
        return componentFailure
          ? { ...result, partial: true, error: result.error || "Quota component request failed" }
          : result;
      }
      const pending = patches(observed);
      // 新版已把续期套餐与一次性赠额分组；旧汇总只能校验完整性，不能覆盖分组数值。
      if (
        ["workbuddy", "workbuddy-ai"].includes(channel) &&
        result.windows.some((v) => v.name === "Extra credits")
      ) {
        const at = pending.findIndex((v) => v.name === "Credits");
        if (at >= 0) {
          const aggregate = pending.splice(at, 1)[0];
          if (aggregate.amount === undefined || aggregate.limit === undefined)
            // 分量缺项时总池也是不完整的，不能沿用 hook 把缺失量折算成 0 后计算的合计。
            for (const name of ["Credits", "Extra credits", "Total credits"])
              pending.push({
                name,
                used: undefined,
                amount: undefined,
                limit: undefined,
                clearDisplay: true,
              });
        }
      }
      const windows = result.windows.map((window, index) => {
        const at = pending.findIndex((p) =>
          p.index !== undefined ? p.index === index : p.name === window.name,
        );
        const patch = at >= 0 ? pending.splice(at, 1)[0] : {};
        const out = { ...window };
        for (const field of numeric) {
          if (!unreadable && !(field in patch)) continue;
          if (unreadable || patch[field] === undefined) delete out[field];
          else out[field] = patch[field];
        }
        if (unreadable || patch.clearDisplay) delete out.display;
        // 组件失败与成功窗口分开；明确标记避免旧 root partial 语义把真实耗尽误降为探测。
        if (
          componentFailure &&
          out.quality === undefined &&
          (count(out.used) !== undefined ||
            count(out.remaining) !== undefined ||
            count(out.balance) !== undefined ||
            (count(out.amount) !== undefined && count(out.limit) !== undefined))
        )
          out.quality = "fresh";
        return out;
      });
      // 缺数字的完整性统一由服务 normalizer 决定，adapter 只保留已观察到的组件失败。
      // 辅助读取失败不能抹去成功数字；没有成功数字时沿原 error 让唯一 owner 保留旧事实。
      const hasNumeric = windows.some((window) =>
        [window.used, window.amount, window.remaining, window.limit, window.balance].some(
          (value) => count(value) !== undefined,
        ),
      );
      observed.clear();
      return {
        ...result,
        windows,
        ...(componentFailure ? { partial: true } : {}),
        ...(componentFailure && !hasNumeric && !result.error
          ? { error: "Quota component request failed" }
          : {}),
      };
    },
  };
}

export async function readPluginQuota(
  channel,
  hooks,
  currentGrant,
  provider,
  scope,
  printOnly,
  report,
) {
  // Zen Free 的 hook 只返回静态套餐名称，没有额度接口；不能把它当作尚未获取。
  if (channel === "opencode-zen-free" || !hooks.auth.usage) return { status: "unsupported" };
  scope.quotaFacts = createQuotaFacts(channel, scope.controller.signal);
  const result =
    channel === "antigravity-cli"
      ? await hooks.auth.usage(currentGrant, provider, {
          printOnly,
          signal: scope.controller.signal,
        })
      : await hooks.auth.usage(currentGrant, provider);
  scope.controller.signal.throwIfAborted();
  if (["expired", "kept", "renewed"].includes(result?.signIn)) await report(result.signIn);
  return scope.quotaFacts ? scope.quotaFacts.apply(result) : result;
}
