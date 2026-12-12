import { pathToFileURL } from "node:url";
import { z } from "zod";
import { createHostApiNetworkTransport } from "../provider-network.js";
import { AuthAuthorizationTracker } from "./authorization-tracker.js";
import type { AuthDriver, AuthDriverNetworkOptions } from "./driver.js";
import { createOwnedAuthDriver } from "./owned-driver.js";

const key = z.string().min(1).max(100);
const label = z.string().min(1).max(512);
const fields = z
  .array(
    z.strictObject({
      key,
      label,
      type: z.enum(["text", "password", "select"]),
      format: z.literal("json").optional(),
      options: z
        .array(z.strictObject({ label, value: key, hint: label.optional() }))
        .max(100)
        .optional(),
      optional: z.boolean().optional(),
      placeholder: label.optional(),
      condition: z.strictObject({ key, value: key }).optional(),
      defaultValue: label.optional(),
    }),
  )
  .max(32);
const methods = z
  .array(
    z.strictObject({
      id: key,
      label,
      type: z.literal("oauth"),
      kind: z.enum(["browser", "local", "import", "credentials"]).optional(),
      description: label.optional(),
      fields: fields.optional(),
    }),
  )
  .min(1)
  .max(32)
  .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);

/** 本地可信模块在 Host 中加载；每个驱动单独持有网络、授权及关闭资源。 */
export async function createLocalOAuthDriver(
  entryPath: string,
  options?: AuthDriverNetworkOptions,
): Promise<AuthDriver> {
  const { createDriver } = await import(/* @vite-ignore */ pathToFileURL(entryPath).href);
  return createOAuthPluginDriver(createDriver, options);
}

type CodexOAuth = Pick<
  import("./native/openai.js").OpenAIAuthDriver,
  "methods" | "authorize" | "fresh"
>;
export type OAuthPluginFactory = (context: {
  fetch: typeof fetch;
  oauth: { codex: CodexOAuth };
}) => AuthDriver | Promise<AuthDriver>;

/** 随包模块与用户导入模块共用校验、网络、交互授权和资源回收。 */
export async function createOAuthPluginDriver(
  createDriver: OAuthPluginFactory,
  options?: AuthDriverNetworkOptions,
): Promise<AuthDriver> {
  if (typeof createDriver !== "function") throw new Error("OAUTH_PLUGIN_INVALID");
  const { OpenAIAuthDriver } = await import("./native/openai.js");
  const network = options ? createHostApiNetworkTransport(options.resolveNetwork) : undefined;
  const tracker = new AuthAuthorizationTracker();
  const fetcher = tracker.fetch(network?.fetch ?? globalThis.fetch);
  const codex = new OpenAIAuthDriver("codex", fetcher);
  const interactive = (method: string) => method === "browser" || method === "device";
  const oauth = {
    codex: {
      methods: async () => (await codex.methods()).filter((method) => interactive(method.id)),
      authorize: async (method: string, inputs: Record<string, string>, signal: AbortSignal) => {
        if (!interactive(method)) throw new Error("Unsupported OAuth method");
        return codex.authorize(method, inputs, signal);
      },
      fresh: codex.fresh.bind(codex),
    },
  };
  const owned = await createOwnedAuthDriver(
    async () => {
      const driver: AuthDriver = await createDriver({ fetch: fetcher, oauth });
      if (
        !driver ||
        driver.routingSingleAttempt !== true ||
        [driver.methods, driver.models, driver.authorize, driver.fetch].some(
          (value) => typeof value !== "function",
        )
      ) {
        if (typeof driver?.dispose === "function") await driver.dispose();
        throw new Error("OAUTH_PLUGIN_INVALID");
      }
      return driver;
    },
    {
      disposeAndWait: async () => {
        try {
          await codex.dispose();
        } finally {
          await network?.disposeAndWait();
        }
      },
    },
  );
  return {
    ...owned,
    methods: async () => methods.parse(await owned.methods()),
    authorize: (method, inputs, signal, observe) =>
      tracker.authorize(() => owned.authorize(method, inputs, signal), observe),
  };
}
