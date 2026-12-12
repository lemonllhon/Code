import {
  factoryImportMethod,
  methodDetails,
  methodPrompts,
  promptApplies,
  promptField,
} from "./method-details.mjs";
import { modelDetails, modelReasoning } from "./model-details.mjs";
const string = (value) => (typeof value === "string" ? value.trim() : "");

export function methodsFor(hooks, channel) {
  const methods = hooks.auth.methods.flatMap((method, index) => {
    if (
      (channel === "zai" || channel === "bigmodel") &&
      index < 2 &&
      index !== (channel === "zai" ? 0 : 1)
    )
      return [];
    const fields = methodPrompts(channel, method)
      .filter((p) => !((channel === "zai" || channel === "bigmodel") && p.key === "site"))
      .map(promptField);
    if (method.type === "api" && !method.authorize)
      fields.unshift({
        key: "key",
        label: method.label || "API key",
        type: "password",
        ...(method.placeholder ? { placeholder: method.placeholder } : {}),
      });
    return [
      {
        id: String(index),
        label: method.label,
        type: method.type,
        ...methodDetails(channel, index, method),
        ...(fields.length ? { fields } : {}),
      },
    ];
  });
  return channel === "factory" ? [...methods, factoryImportMethod] : methods;
}

export async function authorize(hooks, channel, methodId, supplied) {
  if (!methodsFor(hooks, channel).some((m) => m.id === methodId))
    throw new Error("Unknown authentication method");
  const method = hooks.auth.methods[Number(methodId)];
  const prompts = methodPrompts(channel, method);
  const inputs = {
    ...Object.fromEntries(
      prompts.flatMap((p) =>
        typeof (p.defaultValue ?? p.default) === "string"
          ? [[p.key, p.defaultValue ?? p.default]]
          : [],
      ),
    ),
    ...supplied,
    ...(["zai", "bigmodel"].includes(channel) ? { site: channel } : {}),
  };
  for (const prompt of prompts) {
    if (!promptApplies(prompt, inputs)) continue;
    const value = string(inputs[prompt.key]);
    if (!value && prompt.optional) continue;
    if (!value) throw new Error(`${prompt.message || prompt.key} is required`);
    if (prompt.type === "select" && !prompt.options?.some((item) => item.value === value))
      throw new Error(`Invalid ${prompt.key}`);
    const error = prompt.validate?.(value);
    if (error) throw new Error(error);
  }
  if (method.authorize) {
    const result = await method.authorize(inputs);
    const challenge =
      result?.type === "success" ? { method: "auto", callback: async () => result } : result;
    if (!["qoder", "qoder-cn"].includes(channel) || !challenge?.callback) return challenge;
    // 用户按账号授权积分；缺省和重新登录时关闭均显式写入，旧凭据不能遗留同意状态。
    return {
      ...challenge,
      callback: async (...args) => {
        const grant = await challenge.callback(...args);
        return grant?.type === "success"
          ? { ...grant, qoderPaidCredits: inputs.qoderPaidCredits === "on" }
          : grant;
      },
    };
  }
  const key = string(inputs.key);
  if (method.type !== "api" || !key) throw new Error("API key is required");
  delete inputs.key;
  return {
    method: "auto",
    callback: async () => ({
      type: "success",
      key,
      ...(Object.keys(inputs).length ? { metadata: inputs } : {}),
    }),
  };
}

export function grantFrom(result) {
  // 受保护的本地记录只能重新走浏览器授权。只转发已知原因码。
  if (
    result?.type === "failed" &&
    ["OAUTH_ZCODE_KEYSTORE_PROTECTED", "OAUTH_LOCAL_SIGNIN_MISSING"].includes(result.code)
  )
    throw new Error(result.code);
  if (result?.type !== "success")
    throw new Error(string(result?.error) || "Provider did not complete authorization");
  const { type: _type, provider: _provider, ...grant } = result;
  if (string(grant.key)) return { ...grant, type: "api" };
  // CLI-backed grants intentionally hold a profile marker instead of an access token.
  if (!string(grant.access) && !string(grant.refresh) && !string(grant.source))
    throw new Error("Provider returned no credential");
  return { ...grant, type: "oauth" };
}

function wire(npm) {
  if (npm?.includes("anthropic")) return "anthropic-messages";
  if (npm === "@ai-sdk/openai") return "openai-responses";
  // Zed's native Gemini wire is bridged inside the worker to Messages.
  if (npm?.includes("google")) return "anthropic-messages";
  return "openai-chat-completions";
}

export function modelList(provider, models) {
  return Object.entries(models ?? {}).map(([id, model]) => {
    const npm = model.api?.npm ?? model.provider?.npm ?? provider.npm;
    const baseURL = model.api?.url ?? model.provider?.api ?? provider.api;
    if (!string(baseURL)) throw new Error(`Provider gave no endpoint for ${id}`);
    const details = modelDetails(model);
    return {
      id,
      name: string(model.name) || id,
      protocol: wire(npm),
      baseURL,
      ...(model.limit?.context > 0 ? { contextWindow: model.limit.context } : {}),
      ...(model.limit?.output > 0 ? { maxOutputTokens: model.limit.output } : {}),
      // 附件提示是旧兜底，不能盖过当前目录明确声明的输入能力。
      images: details.inputModalities
        ? details.inputModalities.includes("image")
        : model.attachment === true,
      reasoning: modelReasoning(model),
      ...details,
    };
  });
}
