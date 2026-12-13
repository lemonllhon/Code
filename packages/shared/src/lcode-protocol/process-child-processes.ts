import { z } from "zod";

const nonEmptyString = /* @__PURE__ */ z.string().trim().min(1);

export const lcodeProcessChildProcessesParamsSchema = /* @__PURE__ */ z.object({}).strict();

export const lcodeProcessChildProcessSchema = /* @__PURE__ */ z
  .object({
    pid: /* @__PURE__ */ z.number().int().positive(),
    kind: /* @__PURE__ */ z.enum(["mcp", "execd"]).optional(),
    serverName: nonEmptyString,
    mcpSource: /* @__PURE__ */ z.enum(["builtin", "plugin", "custom"]),
    /** 官方/第三方插件的插件名（`plugin:<name>:<key>` 的 name，或官方 host MCP 对应插件）；custom 无 */
    pluginName: nonEmptyString.optional(),
    ownerKind: /* @__PURE__ */ z
      .enum(["session", "project-native", "workflow", "standalone", "workspace-pool"])
      .optional(),
    lifecycleState: /* @__PURE__ */ z.enum(["active", "trimmed", "quiesced", "parking"]).optional(),
  })
  .strict();

export const lcodeProcessChildProcessesResultSchema = /* @__PURE__ */ z
  .object({
    processes: /* @__PURE__ */ z.array(lcodeProcessChildProcessSchema).max(10_000),
  })
  .strict();

export type LCodeProcessChildProcess = z.infer<typeof lcodeProcessChildProcessSchema>;
export type LCodeProcessChildProcessesResult = z.infer<
  typeof lcodeProcessChildProcessesResultSchema
>;
