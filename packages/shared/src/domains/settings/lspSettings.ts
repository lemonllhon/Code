import { z } from "zod";

const path = z.string().min(1).max(32768);
export const lspSettingsTargetSchema = z.strictObject({ workspacePath: path });
export const lspSettingsChangeSchema = lspSettingsTargetSchema.extend({
  root: path,
  kind: z.enum(["enabled", "trusted"]),
  value: z.boolean(),
});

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
export type LspSettingsChange = z.infer<typeof lspSettingsChangeSchema>;
export type LspSettingsSnapshot = z.infer<typeof lspSettingsSnapshotSchema>;
