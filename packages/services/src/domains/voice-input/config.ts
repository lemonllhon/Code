import { readFile, mkdir } from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import {
  atomicWritePrivateTextFile,
  prepareLCodeCredentialStore,
  withFileLock,
} from "@lcode/shared/node";
import { z } from "zod";
import type { VoiceChannelConfig, VoicePersistedConfig, VoiceProbeRecord } from "./contract.js";

const id = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,128}$/)
  .refine((v) => !Object.hasOwn(Object.prototype, v));
const value = z.string().trim().min(1).max(256);
const funasrDraft = z.object({
  url: z.string().max(2048),
  credentialConfigured: z.boolean().optional(),
});
const fields = {
  id,
  name: value,
  enabled: z.boolean(),
  remoteConsentAccepted: z.boolean(),
  allowAsFallback: z.boolean(),
};
const drafts = z
  .array(
    z.discriminatedUnion("kind", [
      z.object({
        ...fields,
        kind: z.literal("funasr"),
        funasr: funasrDraft,
      }),
      z.object({
        ...fields,
        kind: z.literal("local"),
        local: z.object({ modelId: id, revision: id }),
      }),
      z.object({
        ...fields,
        kind: z.literal("aiProvider"),
        aiProvider: z.object({
          mode: z.enum(["existing", "standalone"]),
          providerId: value.optional(),
          credentialId: value.optional(),
          apiBaseUrl: z.string().max(2048).optional(),
          modelId: value,
        }),
      }),
    ]),
  )
  .max(32);
const secret = z.object({
  channelId: id,
  apiKey: z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .regex(/^[^\r\n]+$/),
});
const probeSchema = z.object({
  status: z.enum(["passed", "failed", "unavailable", "untested"]),
  testedRevision: z.number().int().optional(),
  testedAt: z.string().optional(),
  reason: z.string().optional(),
  latencyMs: z.number().optional(),
  cooldownUntil: z.string().optional(),
});
const fileSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().positive(),
  channels: z.array(
    z.object({
      ...fields,
      kind: z.enum(["funasr", "local", "aiProvider"]),
      configRevision: z.number().int().positive(),
      probe: probeSchema,
      funasr: funasrDraft
        .extend({
          // 持久化的是 URL 规范化后的编码，中文路径长度可超过原输入上限。
          url: z.string(),
          credentialVersion: z.number().int().nonnegative().optional(),
        })
        .optional(),
      local: z.object({ modelId: id, revision: id }).optional(),
      aiProvider: z
        .object({
          mode: z.enum(["existing", "standalone"]),
          providerId: value.optional(),
          credentialId: value.optional(),
          apiBaseUrl: z.string().optional(),
          modelId: value,
          credentialConfigured: z.boolean().optional(),
          credentialVersion: z.number().int().optional(),
        })
        .optional(),
    }),
  ),
  encrypted: z.record(id, z.string()),
  bindings: z.record(id, z.string()),
});
export interface PrivateConfig extends VoicePersistedConfig {
  encrypted: Record<string, string>;
  bindings: Record<string, string>;
}
function privateHost(host: string) {
  return (
    /^(localhost|\[::1\]|127\..+|10\..+|192\.168\..+|172\.(1[6-9]|2\d|3[01])\..+)$/.test(host) &&
    (host === "localhost" || host === "[::1]" || /^\d+\.\d+\.\d+\.\d+$/.test(host))
  );
}
export function checkedUrl(input: string, ws = false) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid voice service URL");
  }
  const secure = ws ? "wss:" : "https:";
  const local = ws ? "ws:" : "http:";
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    // URL 解析器会丢弃空用户信息，空查询和空片段也会返回空串。
    (ws && (/[?#]/.test(url.href) || /^[^:]+:\/\/[^/]*@/.test(input.trim()))) ||
    (url.protocol !== secure && !(url.protocol === local && privateHost(url.hostname)))
  )
    throw new Error("Voice service requires a secure or trusted LAN URL");
  return url.href;
}
export function identity(channel: VoiceChannelConfig) {
  const a = channel.aiProvider;
  return JSON.stringify([
    channel.kind,
    channel.funasr?.url,
    channel.funasr?.credentialConfigured ?? false,
    channel.funasr?.credentialVersion ?? 0,
    channel.local?.modelId,
    channel.local?.revision,
    a?.mode,
    a?.apiBaseUrl,
    a?.providerId,
    a?.credentialId,
    a?.credentialVersion,
    a?.modelId,
  ]);
}
export function passed(c: VoiceChannelConfig) {
  return (
    c.probe.status === "passed" &&
    c.probe.testedRevision === c.configRevision &&
    (!c.probe.cooldownUntil || Date.parse(c.probe.cooldownUntil) <= Date.now())
  );
}
export function allowed(c: VoiceChannelConfig) {
  return c.enabled && (c.kind === "local" || c.remoteConsentAccepted) && passed(c);
}

export function createVoiceConfig(root: string, notify: () => void) {
  const file = join(root, "config.json");
  // 语音密钥的密文与设置同一事务更新。复用应用加密服务，不暴露通用凭据读取通道。
  let pendingCipher: ReturnType<typeof prepareLCodeCredentialStore> | undefined;
  const cipher = () =>
    (pendingCipher ??= prepareLCodeCredentialStore(join(root, "credentials.json")).catch(
      (error) => {
        pendingCipher = undefined;
        throw error;
      },
    ));
  let watcher: FSWatcher | undefined;
  let disposed = false;
  async function begin() {
    if (watcher || disposed) return;
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (watcher || disposed) return;
    watcher = watch(root, { persistent: false }, (_event, path) => {
      if (!path || String(path) === "config.json") notify();
    });
    watcher.on("error", () => {
      watcher?.close();
      watcher = undefined;
      notify();
    });
  }
  async function read(): Promise<PrivateConfig> {
    await begin();
    try {
      const state = fileSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
      if (state.success) {
        // 读取时也校验地址与凭据，避免手工改写的配置把令牌带入公开快照或明文连接。
        const { channels, encrypted } = state.data;
        const valid = channels.every((c) => {
          if (c.kind !== "funasr") return !c.funasr;
          const f = c.funasr;
          if (!f || !!f.credentialConfigured !== !!encrypted[c.id]) return false;
          // 旧版本曾允许结尾空的 ? 或 #，不能让一个旧地址阻断所有服务的读取。
          if (f.credentialConfigured === undefined) f.url = f.url.replace(/\?#?$|#$/, "");
          const url = checkedUrl(f.url, true);
          return !f.credentialConfigured || url.startsWith("wss:");
        });
        if (valid && new Set(channels.map((c) => c.id)).size === channels.length) return state.data;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { schemaVersion: 1, revision: 1, channels: [], encrypted: {}, bindings: {} };
    }
    throw new Error("Cannot read voice settings");
  }
  async function update(change: (s: PrivateConfig) => boolean) {
    await begin();
    const result = await withFileLock(file, async () => {
      const state = await read();
      if (!change(state)) return;
      state.revision++;
      await atomicWritePrivateTextFile(file, JSON.stringify(state));
      return state;
    });
    if (result) notify();
    return result;
  }
  async function save(
    expected: number,
    input: VoiceChannelConfig[],
    credential?: { channelId: string; apiKey: string },
  ) {
    const parsed = drafts.safeParse(input);
    const key = secret.optional().safeParse(credential);
    if (
      !parsed.success ||
      !key.success ||
      new Set(parsed.data.map((c) => c.id)).size !== parsed.data.length
    )
      throw new Error("Invalid voice settings");
    const nextSecret = key.data;
    if (nextSecret) {
      const target = parsed.data.find((c) => c.id === nextSecret.channelId);
      if (
        !(target?.kind === "aiProvider" && target.aiProvider.mode === "standalone") &&
        !(target?.kind === "funasr" && checkedUrl(target.funasr.url, true).startsWith("wss:"))
      )
        throw new Error("Invalid credential target");
    }
    const encryptedKey = nextSecret ? (await cipher()).encrypt(nextSecret.apiKey) : undefined;
    await update((state) => {
      if (state.revision !== expected) throw new Error("Voice settings changed. Reload and retry.");
      const secrets: Record<string, string> = {},
        bindings: Record<string, string> = {};
      state.channels = parsed.data.map((draft) => {
        const old = state.channels.find((item) => item.id === draft.id);
        const c: VoiceChannelConfig = {
          ...draft,
          configRevision: old?.configRevision ?? 1,
          probe: { status: "untested" },
        };
        if (draft.kind === "funasr") {
          const url = checkedUrl(draft.funasr.url, true);
          // 旧客户端会省略凭据标记。只在同通道、同地址保留令牌，明确清除或换址时丢弃。
          const prior = old?.kind === "funasr" ? old.funasr : undefined;
          const replacing = nextSecret?.channelId === c.id;
          const keep = prior?.url === url && draft.funasr.credentialConfigured !== false;
          const encrypted = replacing ? encryptedKey : keep ? state.encrypted[c.id] : undefined;
          if (encrypted) secrets[c.id] = encrypted;
          const changed = replacing || (prior?.credentialConfigured && !encrypted);
          c.funasr = {
            url,
            credentialConfigured: !!encrypted,
            credentialVersion: (prior?.credentialVersion ?? 0) + (changed ? 1 : 0),
          };
        }
        if (draft.kind === "aiProvider") {
          const a = draft.aiProvider;
          if (a.mode === "existing") {
            if (!a.providerId) throw new Error("Choose a voice provider");
            c.aiProvider = {
              mode: a.mode,
              providerId: a.providerId,
              credentialId: a.credentialId,
              modelId: a.modelId,
            };
          } else {
            const url = checkedUrl(a.apiBaseUrl ?? "");
            // 地址变化不复用旧密钥，避免把原供应商凭据带给新接收方。
            const previous =
              old?.kind === "aiProvider" &&
              old.aiProvider?.mode === "standalone" &&
              old.aiProvider.apiBaseUrl === url
                ? state.encrypted[c.id]
                : undefined;
            const replacing = nextSecret?.channelId === c.id;
            const encrypted = replacing ? encryptedKey : previous;
            if (encrypted) secrets[c.id] = encrypted;
            c.aiProvider = {
              mode: a.mode,
              apiBaseUrl: url,
              modelId: a.modelId,
              credentialConfigured: !!encrypted,
              credentialVersion: (old?.aiProvider?.credentialVersion ?? 0) + (replacing ? 1 : 0),
            };
          }
        }
        if (old && identity(old) === identity(c)) {
          c.probe = old.probe;
          if (state.bindings[c.id]) bindings[c.id] = state.bindings[c.id]!;
        } else if (old) c.configRevision++;
        if (c.kind !== "local" && !c.remoteConsentAccepted) c.enabled = false;
        return c;
      });
      state.encrypted = secrets;
      state.bindings = bindings;
      return true;
    });
  }
  async function record(channel: VoiceChannelConfig, probe: VoiceProbeRecord, binding?: string) {
    return update((s) => {
      const current = s.channels.find((c) => c.id === channel.id);
      if (
        !current ||
        current.configRevision !== channel.configRevision ||
        identity(current) !== identity(channel) ||
        current.probe.testedAt !== channel.probe.testedAt
      )
        return false;
      current.probe = probe;
      if (binding) s.bindings[channel.id] = binding;
      else delete s.bindings[channel.id];
      return true;
    });
  }
  return {
    read,
    save,
    record,
    update,
    async decrypt(state: PrivateConfig, channelId: string) {
      const encrypted = state.encrypted[channelId];
      if (!encrypted) throw new Error("Voice credential not configured");
      const value = (await cipher()).decrypt(encrypted);
      // 通用存储兼容旧版明文，语音配置从首版开始只保存密文，不能把损坏的数据当令牌发送。
      if (!value || value === encrypted) throw new Error("Invalid voice credential");
      return value;
    },
    dispose() {
      disposed = true;
      watcher?.close();
    },
  };
}
export type VoiceConfig = ReturnType<typeof createVoiceConfig>;
