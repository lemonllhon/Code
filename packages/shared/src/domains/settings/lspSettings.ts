import { z } from "zod";
import { lspServerSchema } from "../workspace-git/lsp.js";

const path = z.string().min(1).max(32768);
export const lspSettingsTargetSchema = z.strictObject({ workspacePath: path });
export const lspEditorTargetSchema = lspSettingsTargetSchema.extend({ root: path });
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const servers = z.array(lspServerSchema).max(64);
export const lspServerConfigSchema = z.strictObject({
  revision,
  servers: servers.nullable(),
});

export const lspServerListSchema = servers.refine((entries) => {
  const ids = new Set<string>();
  const extensions = new Set<string>();
  for (const server of entries) {
    if (ids.has(server.id) || !Object.keys(server.extensions).length) return false;
    ids.add(server.id);
    if (
      [server.id, server.command, ...server.args, ...Object.values(server.extensions)].some(
        (text) => text.includes("\0") || text.length > 32768,
      )
    )
      return false;
    for (const extension of Object.keys(server.extensions)) {
      if (extensions.has(extension)) return false;
      extensions.add(extension);
    }
  }
  return extensions.size <= 256;
});

export const lspSettingsChangeSchema = z.union([
  lspEditorTargetSchema.extend({ kind: z.enum(["enabled", "trusted"]), value: z.boolean() }),
  lspEditorTargetSchema.extend({ kind: z.literal("reload") }),
  lspEditorTargetSchema.extend({
    kind: z.literal("servers"),
    revision,
    value: lspServerListSchema.nullable(),
  }),
]);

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
      }),
    )
    .max(64),
});

export const lspSettingsSnapshotSchema = lspStatusSchema.extend({
  servers: lspStatusSchema.shape.servers.nullable(),
});
export type LspSettingsTarget = z.infer<typeof lspSettingsTargetSchema>;
export type LspEditorTarget = z.infer<typeof lspEditorTargetSchema>;
export type LspServerConfig = z.infer<typeof lspServerConfigSchema>;
export type LspSettingsChange = z.infer<typeof lspSettingsChangeSchema>;
export type LspSettingsSnapshot = z.infer<typeof lspSettingsSnapshotSchema>;
