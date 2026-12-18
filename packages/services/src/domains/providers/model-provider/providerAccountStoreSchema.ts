import { z } from "zod";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type { AuthDriver, AuthDriverFactory } from "@lcode/provider-node";
import {
  providerAccountModelSchema,
  providerAccountCheckinStateSchema,
  type ProviderAccountChannel,
  type ProviderAccount,
} from "@lcode/shared";
import { resolveClaudeSignInExpiresAt } from "./providerAccountAuthProjection.js";

const DEFAULT_CHANNEL_DISCOVERY_CONCURRENCY = 2;

export async function loadProviderAuthChannels(
  channels: readonly {
    id: string;
    name: string;
    pluginVersion?: string;
    risk?: boolean;
    riskNote?: string;
  }[],
  factory: AuthDriverFactory,
  retire: (driver: AuthDriver) => void | Promise<void>,
  concurrency = DEFAULT_CHANNEL_DISCOVERY_CONCURRENCY,
): Promise<readonly ProviderAccountChannel[]> {
  // 根因：原先 Promise.all 并发创建全部 27 个渠道 driver（约 22 个 3 MB V8 Worker Isolate），
  // 启动后 T+2 分钟瞬间把 utility_host RSS 从 230 MB 推高到 ~470 MB 且难以回落。
  // 修复依据：限制有界并发（默认 2）并等待临时 driver 回收完成后再启动下一渠道，将峰值常驻内存压低一个量级。
  const results = Array.from<ProviderAccountChannel>({ length: channels.length });
  const workerCount = Math.max(1, Math.min(concurrency, channels.length));
  let nextIndex = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < channels.length) {
        const index = nextIndex++;
        const channel = channels[index]!;
        let driver: AuthDriver | undefined;
        try {
          driver = await factory(channel.id);
          results[index] = {
            ...channel,
            methods: await driver.methods(),
            checkinSupported: Boolean(driver.checkin),
          };
        } catch {
          results[index] = {
            ...channel,
            methods: [],
            error: "Authorization driver unavailable",
          };
        } finally {
          // 探测结果可独立使用，临时 driver 失败仍归 Host 的原清理账本；等待回收避免并发叠加。
          if (driver) await Promise.resolve(retire(driver)).catch(() => {});
        }
      }
    }),
  );
  return results;
}
export const PROVIDER_AUTH_CHANNELS = [
  ["bigmodel", "BigModel Coding Plan"],
  ["zai", "Z.AI Coding Plan"],
  ["codex", "OpenAI Codex"],
  ["plugin-lemon-codex", "Lemon Codex"],
  ["chatgpt-api", "ChatGPT API"],
  ["copilot", "GitHub Copilot"],
  ["gemini", "Google Gemini CLI"],
  ["antigravity-cli", "Antigravity CLI"],
  ["claude", "Claude Code"],
  ["cline", "Cline"],
  ["commandcode-plan", "Command Code"],
  ["cursor", "Cursor"],
  ["devin", "Devin"],
  ["dumate", "Baidu DuMate"],
  ["aws-quick", "Amazon Quick"],
  ["factory", "Factory"],
  ["grok", "Grok"],
  ["kiro", "Kiro"],
  ["minimax-code", "MiniMax Coding Plan"],
  ["minimax-code-global", "MiniMax Global"],
  ["mimo-app", "MiMo"],
  ["qoder", "Qoder"],
  ["qoder-cn", "Qoder CN"],
  ["qoder-team", "Qoder CN Teams"],
  ["trae-cn", "Trae CN"],
  ["trae-global", "Trae Global"],
  ["workbuddy", "WorkBuddy"],
  ["workbuddy-ai", "WorkBuddy AI"],
  ["zed", "Zed"],
].map(([id, name]) => ({ id: id!, name: name! }));
export const grantSchema = z.object({ type: z.enum(["oauth", "api"]) }).passthrough();
export const modelSchema = providerAccountModelSchema
  .extend({ baseURL: z.string().url() })
  .strict();
export const accountSchema = z
  .object({
    connectionId: z.string().uuid(),
    // 读取与事务写入共用同一身份，避免旧账号进入第二个调度池或再次授权时重复连接。
    channelId: z.string().transform(normalizeProviderAuthChannelId),
    displayName: z.string(),
    enabled: z.boolean(),
    generation: z.number().int(),
    catalogCheckedAt: z.string().datetime().optional(),
    restoreEpoch: z.string().uuid().optional(),
    routingEpoch: z.number().int().nonnegative().optional(),
    checkin: providerAccountCheckinStateSchema.optional(),
    grant: grantSchema,
    models: z.array(modelSchema),
    error: z.string().optional(),
    authorizationStatus: z.enum(["expired", "kept", "renewed"]).optional(),
  })
  .strict();
export const storeSchema = z
  .object({ version: z.literal(1), accounts: z.array(accountSchema) })
  .strict();
export type StoredAccount = z.infer<typeof accountSchema>;
export function projectProviderAccount(
  account: StoredAccount,
  running = false,
  now = Date.now(),
): ProviderAccount {
  const signInExpiresAt = resolveClaudeSignInExpiresAt(account, now);
  return {
    connectionId: account.connectionId,
    channelId: account.channelId,
    displayName: account.displayName,
    enabled: account.enabled,
    status: account.error ? "error" : "ready",
    models: account.models.map(({ baseURL: _url, ...model }) => model),
    ...(account.checkin || running
      ? {
          checkin: {
            ...account.checkin,
            automatic: account.checkin?.automatic ?? false,
            ...(running ? { running: true } : {}),
          },
        }
      : {}),
    ...(account.error ? { error: account.error } : {}),
    ...(account.authorizationStatus ? { authorizationStatus: account.authorizationStatus } : {}),
    ...(signInExpiresAt ? { signInExpiresAt } : {}),
  };
}
