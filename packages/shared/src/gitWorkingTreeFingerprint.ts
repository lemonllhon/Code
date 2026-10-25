import { z } from "zod";

/** 只用于候选路径判等，不能充当提交授权或冻结状态。 */
export const gitWorkingTreeFingerprintResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      version: z.literal(1),
      status: z.literal("available"),
      entries: z
        .array(
          z
            .object({
              path: z
                .string()
                .min(1)
                .refine((value) => !value.includes("\0")),
              repoRelativePath: z
                .string()
                .min(1)
                .refine((value) => !value.includes("\0")),
              section: z.enum(["staged", "unstaged", "untracked", "conflicted"]),
              fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
            })
            .strict(),
        )
        .max(100_000),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      status: z.literal("unavailable"),
      reason: z.enum(["not-repository", "changed", "read-failed", "budget"]),
    })
    .strict(),
]);

export type GitWorkingTreeFingerprintResult = z.infer<typeof gitWorkingTreeFingerprintResultSchema>;
