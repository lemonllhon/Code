import { z } from "zod";

const path = z
  .string()
  .min(1)
  .max(32768)
  .refine((value) => !value.includes("\0"));
export const lspSettingsTargetSchema = z.strictObject({ workspacePath: path });
const target = lspSettingsTargetSchema.extend({ root: path });
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const lspOptionalIdSchema = /* @__PURE__ */ z.enum(["jdtls", "csharp-ls", "dart"]);
export const lspManagedIdSchema = /* @__PURE__ */ z.enum([
  "typescript",
  "react",
  "basedpyright",
  "vue",
  "yaml",
  "xml",
  "json",
  "css",
  "toml",
  "tailwind",
  "markdown",
  "bash",
  "phpantom",
  "gopls",
  "rust-analyzer",
  "clangd",
  ...lspOptionalIdSchema.options,
]);
export const lspDisabledServersSchema = z
  .array(lspManagedIdSchema)
  .max(lspManagedIdSchema.options.length)
  .refine((ids) => new Set(ids).size === ids.length);
export type LspManagedId = z.infer<typeof lspManagedIdSchema>;
export type LspOptionalId = z.infer<typeof lspOptionalIdSchema>;
const packageTarget = target.extend({ kind: z.literal("package"), id: lspOptionalIdSchema });
export const lspSettingsChangeSchema = z.union([
  target.extend({ kind: z.enum(["enabled", "trusted"]), value: z.boolean() }),
  target.extend({ kind: z.literal("reload") }),
  target.extend({
    kind: z.literal("autoFetchDependencies"),
    value: z.literal(true),
    confirmed: z.literal(true),
  }),
  target.extend({ kind: z.literal("autoFetchDependencies"), value: z.literal(false) }),
  target.extend({ kind: z.literal("retryDependencies") }),
  target.extend({ kind: z.literal("restore"), revision }),
  target.extend({ kind: z.literal("server"), id: lspManagedIdSchema, value: z.boolean() }),
  packageTarget.extend({
    action: z.enum(["install", "dependency", "uninstallDependency", "update", "uninstall"]),
  }),
  packageTarget.extend({ action: z.literal("import"), directory: path }),
]);
export type LspSettingsFailure =
  | "conflict"
  | "busy"
  | "network"
  | "checksum"
  | "unsupported"
  | "unmanaged"
  | "installFailed"
  | "reloadFailed"
  | "invalidArchive";

/** CLI discovery only. Never transport executable definitions or the user's other roots. */
export const lspStatusSchema = z.strictObject({
  root: path,
  enabled: z.boolean(),
  trusted: z.boolean(),
  source: z.enum(["automatic", "explicit"]),
  servers: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(128),
        status: z.enum(["available", "missing", "disabled", "untrusted", "invalid"]),
        detail: z.string().min(1).max(128).optional(),
        switchedOff: z.boolean().optional(),
        packInstalled: z.boolean().optional(),
        sdkVersion: z
          .string()
          .regex(/^[0-9][0-9a-zA-Z.+_-]{0,63}$/)
          .optional(),
        sdkSource: z.enum(["system", "managed"]).optional(),
        managed: z.boolean().optional(),
        managedSdk: z.boolean().optional(),
      }),
    )
    .max(64),
});

export const lspMavenStatusSchema = /* @__PURE__ */ z.strictObject({
  localRepository: path.optional(),
  mode: z.enum(["m2e", "synthetic"]),
  missingCount: z.int().nonnegative(),
  missingExamples: z.array(z.string().min(1).max(160)).max(5),
});

export const lspSettingsSnapshotSchema = lspStatusSchema.extend({
  autoFetchDependencies: z.boolean().optional(),
  dependencyStatus: z.enum(["checking", "fetching", "ready", "failed"]).optional(),
  mavenDependenciesMissing: z.boolean().optional(),
  mavenStatus: lspMavenStatusSchema.optional(),
  revision: revision.optional(),
  servers: lspStatusSchema.shape.servers.nullable(),
});
export type LspSettingsTarget = z.infer<typeof lspSettingsTargetSchema>;
export type LspSettingsChange = z.infer<typeof lspSettingsChangeSchema>;
export type LspSettingsSnapshot = z.infer<typeof lspSettingsSnapshotSchema>;

export const lspWorkspaceStatusesRequestSchema = /* @__PURE__ */ (() =>
  z.strictObject({ workspacePaths: z.array(path).max(512) }))();
export const lspWorkspaceStatusSchema = /* @__PURE__ */ (() => {
  const known = lspSettingsTargetSchema.extend({
    root: path,
    enabled: z.boolean(),
    trusted: z.boolean(),
    running: z.boolean(),
    activeServers: z.array(z.string().min(1).max(128)).max(64).optional(),
    dependencyStatus: z.enum(["checking", "fetching", "ready", "failed"]).optional(),
    configRevision: z.string().min(1).max(64).optional(),
  });
  return z.union([known, lspSettingsTargetSchema]);
})();
export type LspWorkspaceStatus = z.infer<typeof lspSettingsTargetSchema> &
  Partial<z.infer<(typeof lspWorkspaceStatusSchema.options)[0]>>;
