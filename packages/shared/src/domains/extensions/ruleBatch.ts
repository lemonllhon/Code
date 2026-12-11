import { z } from "zod";
const key = z.string().min(1).max(65536);
export const ruleBatchScopeSchema = z.strictObject({ projectId: key, origin: key });
export type RuleBatchScope = z.infer<typeof ruleBatchScopeSchema>;
const entry = z.strictObject({
  memberId: key,
  workspacePath: key,
  identity: key,
  deviceId: key.optional(),
  path: key,
  targetId: z.string().length(64),
  expectedRevision: z.string().nullable(),
  operationId: z.uuid(),
  state: z.enum(["unsent", "sent", "saved"]),
});
export const ruleBatchSchema = z.strictObject({
  id: z.uuid(),
  scope: ruleBatchScopeSchema,
  revision: z.number().int().nonnegative(),
  text: z.string().trim().min(1).max(4096),
  targets: z.array(entry).min(2).max(20),
});
export type RuleBatch = z.infer<typeof ruleBatchSchema>;
export const ruleBatchChangeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("begin"), batch: ruleBatchSchema }),
  z.strictObject({
    type: z.literal("advance"),
    id: z.uuid(),
    version: z.number().int().nonnegative(),
    operationId: z.uuid(),
    state: z.enum(["sent", "saved"]),
  }),
  z.strictObject({
    type: z.literal("close"),
    id: z.uuid(),
    version: z.number().int().nonnegative(),
  }),
]);
export type RuleBatchChange = z.infer<typeof ruleBatchChangeSchema>;
