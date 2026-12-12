import { z } from "zod";

export const lspOperations = [
  "goToDefinition",
  "findReferences",
  "goToImplementation",
  "hover",
] as const;
export const lspOperationSchema = z.enum(lspOperations);
export type LspOperation = z.infer<typeof lspOperationSchema>;
export const lspServerSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  command: z.string().min(1),
  args: z.array(z.string()).max(64),
  extensions: z.record(z.string().regex(/^\.[a-z0-9_-]+$/), z.string().trim().min(1)),
});
export type LspServer = z.infer<typeof lspServerSchema>;
export const lspQuerySchema = z.strictObject({
  operation: lspOperationSchema,
  filePath: z.string().min(1).max(32768),
  position: z.strictObject({ line: z.int().nonnegative(), character: z.int().nonnegative() }),
});
export const lspCapabilitiesSchema = z.strictObject({
  version: z.literal(1),
  extensions: z.array(z.string().min(2)).max(256),
});
const cursor = z.strictObject({ line: z.int().positive(), character: z.int().positive() });
const range = z
  .strictObject({ start: cursor, end: cursor })
  .refine(
    ({ start, end }) =>
      end.line > start.line || (end.line === start.line && end.character >= start.character),
  );
export function isRelativeLspPath(path: string) {
  return !/^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path) && !path.split(/[/\\]/u).includes("..");
}

export const lspResultSchema = z
  .strictObject({
    operation: lspOperationSchema,
    status: z.enum(["ok", "empty", "partial"]),
    locations: z
      .array(
        z.strictObject({
          file_path: z.string().min(1).max(32768).refine(isRelativeLspPath),
          range,
        }),
      )
      .max(100)
      .optional(),
    hover: z
      .strictObject({ text: z.string().max(16000), range: range.optional() })
      .nullable()
      .optional(),
    truncated: z.boolean(),
    omitted: z.int().nonnegative(),
    reasons: z
      .array(z.enum(["output_limit", "location_limit", "scope_filtered"]))
      .max(3)
      .optional(),
  })
  .refine(({ status, locations, hover, truncated, omitted, reasons }) => {
    if (status === "partial") return true;
    const found = Boolean(locations?.length || hover?.text);
    return !truncated && omitted === 0 && !reasons?.length && (status === "ok") === found;
  })
  .refine((value) =>
    value.operation === "hover"
      ? value.hover !== undefined && value.locations === undefined
      : value.locations !== undefined && value.hover === undefined,
  );
export type LspResult = z.infer<typeof lspResultSchema>;
