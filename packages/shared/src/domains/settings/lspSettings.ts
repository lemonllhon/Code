import { z } from "zod";

const path = z
  .string()
  .min(1)
  .max(32768)
  .refine((value) => !value.includes("\0"));
export const lspSettingsTargetSchema = z.strictObject({ workspacePath: path });
const target = lspSettingsTargetSchema.extend({ root: path });
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const lspOptionalIdSchema = z.enum(["jdtls", "csharp-ls"]);
export const lspManagedIdSchema = z.enum([
  "typescript",
  "basedpyright",
  "vue",
  "phpantom",
  "gopls",
  "rust-analyzer",
  "clangd",
  "dart",
  ...lspOptionalIdSchema.options,
]);
export const lspDisabledServersSchema = z
  .array(lspManagedIdSchema)
  .max(lspManagedIdSchema.options.length)
  .refine((ids) => new Set(ids).size === ids.length);
export type LspManagedId = z.infer<typeof lspManagedIdSchema>;
export type LspOptionalId = z.infer<typeof lspOptionalIdSchema>;
const packageTarget = target.extend({ kind: z.literal("package"), id: lspOptionalIdSchema });
export const lspCargoManifestSchema = z
  .string()
  .max(268)
  .refine((value) => {
    if (value === "Cargo.toml") return true;
    const [name, file, ...extra] = value.split("/");
    return Boolean(
      name &&
      !name.startsWith(".") &&
      !name.includes("\\") &&
      !/[:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) &&
      !/[. ]$/u.test(name) &&
      file === "Cargo.toml" &&
      !extra.length,
    );
  });
export const LSP_CARGO_MANIFEST_LIMIT = 32;
export const lspSettingsChangeSchema = z.union([
  target.extend({ kind: z.enum(["enabled", "trusted"]), value: z.boolean() }),
  target.extend({ kind: z.literal("reload") }),
  target.extend({
    kind: z.literal("fetchCargo"),
    manifest: lspCargoManifestSchema,
    confirmed: z.literal(true),
  }),
  target.extend({ kind: z.literal("restore"), revision }),
  target.extend({ kind: z.literal("server"), id: lspManagedIdSchema, value: z.boolean() }),
  packageTarget.extend({ action: z.enum(["install", "dependency", "update", "uninstall"]) }),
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
  | "cargoFetchFailed"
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
        managed: z.boolean().optional(),
      }),
    )
    .max(64),
});

export const lspSettingsSnapshotSchema = lspStatusSchema.extend({
  cargoManifests: z.array(lspCargoManifestSchema).max(LSP_CARGO_MANIFEST_LIMIT).optional(),
  revision: revision.optional(),
  servers: lspStatusSchema.shape.servers.nullable(),
});
export type LspSettingsTarget = z.infer<typeof lspSettingsTargetSchema>;
export type LspSettingsChange = z.infer<typeof lspSettingsChangeSchema>;
export type LspSettingsSnapshot = z.infer<typeof lspSettingsSnapshotSchema>;
