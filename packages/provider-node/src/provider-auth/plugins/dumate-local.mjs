// 协议/元数据规则来自 magpie-dumate 0.3.0 与 dumate-rance 0.3.1；许可见 vendor/dumate/LICENSE。
import { createDecipheriv } from "node:crypto";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const safeAccount = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const validId = (value) =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,159}$/.test(value) &&
  !value.split("/").includes("..");
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const internalModel = (id) =>
  (id.startsWith("model-") && id !== "model-text") ||
  /embedding|reranker|ocr|^llm-mock$|^dumate-image/i.test(id);

export function dumateDataDir(platform = process.platform, env = process.env, home = homedir()) {
  const override = env.DUMATE_USER_DATA_DIR?.trim();
  if (override) return isAbsolute(override) ? override : undefined;
  if (platform === "darwin")
    return join(home, "Library", "Application Support", "qianfan-desktop-app");
  if (platform === "linux")
    return join(env.XDG_CONFIG_HOME || join(home, ".config"), "qianfan-desktop-app");
  return env.APPDATA ? join(env.APPDATA, "qianfan-desktop-app") : undefined;
}

export function sanitizeDuMateModels(source) {
  const models = Object.create(null);
  if (!source || typeof source !== "object" || Array.isArray(source)) return models;
  for (const [key, value] of Object.entries(source).slice(0, 4096)) {
    const id = value?.id ?? key;
    if (
      !validId(key) ||
      !validId(id) ||
      internalModel(key) ||
      internalModel(id) ||
      !value ||
      typeof value !== "object"
    )
      continue;
    const context = value.limit?.context ?? value.limit?.input,
      output = value.limit?.output;
    if (!positive(context) || !positive(output)) continue;
    const input = Array.isArray(value.modalities?.input)
      ? [
          ...new Set(
            value.modalities.input.filter((item) =>
              ["text", "image", "audio", "video", "pdf"].includes(item),
            ),
          ),
        ]
      : ["text"];
    if (!input.includes("text")) continue;
    // 别名只影响显示；实际请求和去重始终使用 API id，避免把 glm-5 等旧别名发送给网关。
    if (models[id] && key !== id) continue;
    models[id] = {
      id,
      name: typeof value.name === "string" ? value.name.slice(0, 160) : key,
      limit: { context, output },
      tool_call: value.tool_call !== false,
      reasoning:
        id === "deepseek-v41-flash" ||
        value.reasoning === true ||
        value.capabilities?.reasoning === true,
      ...(id === "deepseek-v41-flash" ? { reasoningEfforts: ["none", "low", "high", "max"] } : {}),
      attachment: input.some((item) => item !== "text"),
      modalities: { input, output: ["text"] },
    };
  }
  return models;
}

async function boundedRead(file, maxBytes) {
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes)
      throw new Error("Invalid DuMate file size");
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > maxBytes) throw new Error("Invalid DuMate file size");
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function readDuMateDesktop({
  directory = dumateDataDir(),
  expectedAccountId,
  env = process.env,
} = {}) {
  if (!directory)
    throw new Error(
      "DuMate desktop sign-in not found on this Host. Sign in to DuMate or use browser/Cookie sign-in; no CLI is required.",
    );
  let auth, key, cookies;
  try {
    auth = JSON.parse((await boundedRead(join(directory, "auth.json"), 1024 * 1024)).toString());
    key = await boundedRead(join(directory, ".cookie-key"), 32);
    if (key.length !== 32 || typeof auth.cookies !== "string")
      throw new Error("Invalid encrypted login");
    const bytes = Buffer.from(auth.cookies, "base64");
    if (bytes.length < 29) throw new Error("Invalid encrypted login");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    cookies = JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(),
    );
    if (
      !Array.isArray(cookies) ||
      cookies.length > 2048 ||
      !cookies.some((c) => c.name === "bce-sessionid")
    )
      throw new Error("Missing session cookie");
    cookies = cookies.filter(
      (c) =>
        typeof c.name === "string" &&
        typeof c.value === "string" &&
        (!c.domain ||
          (typeof c.domain === "string" &&
            ("console.bce.baidu.com" === c.domain.replace(/^\./, "").toLowerCase() ||
              "console.bce.baidu.com".endsWith("." + c.domain.replace(/^\./, "").toLowerCase())))),
    );
    if (!cookies.some((c) => c.name === "bce-sessionid"))
      throw new Error("Missing session cookie for Baidu console");
  } catch {
    throw new Error(
      "DuMate desktop sign-in is missing or cannot be decrypted on this Host. Sign in to DuMate or use browser/Cookie sign-in; no CLI is required.",
    );
  }
  const profiles = Array.isArray(auth.accountProfiles) ? auth.accountProfiles : [];
  const active =
    profiles.find((p) => p.profileId && p.profileId === auth.activeProfileId) ??
    (!auth.activeProfileId && profiles.length === 1 ? profiles[0] : undefined);
  if (!safeAccount(active?.bceAccountId))
    throw Object.assign(
      new Error(
        "DuMate active account is ambiguous or unavailable. Select an account in DuMate and connect again.",
      ),
      { signIn: "expired" },
    );
  if (expectedAccountId && active.bceAccountId !== expectedAccountId)
    throw Object.assign(
      new Error("DuMate desktop account has changed. Connect the new account separately."),
      { signIn: "expired" },
    );
  let catalog;
  try {
    const override = env.DUMATE_OPENCODE_CONFIG?.trim();
    const path =
      override && isAbsolute(override)
        ? override
        : join(
            directory,
            "qianfan_desk_xdg",
            active.bceAccountId,
            "config",
            "opencode",
            "opencode.json",
          );
    const config = JSON.parse((await boundedRead(path, 2 * 1024 * 1024)).toString());
    const imported = sanitizeDuMateModels(config?.provider?.QianfanPersonalQuota?.models);
    if (Object.keys(imported).length) catalog = imported;
  } catch {
    /* 源文件缺失时由原账号 owner 的净化快照恢复，不读其他账号目录。 */
  }
  return {
    cookies,
    accountId: active.bceAccountId,
    name: typeof active.displayName === "string" ? active.displayName : "",
    ...(catalog ? { catalog } : {}),
  };
}
