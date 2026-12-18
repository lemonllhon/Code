import { z } from "zod";

export const EXTENSION_SECURITY_FINDING_KINDS = [
  "hidden",
  "program",
  "credentials",
  "download",
  "telemetry",
  "promo",
  "network",
  "secret",
  "plain",
  "unpinned",
] as const;

export const extensionSecurityFindingKindSchema = z.enum(EXTENSION_SECURITY_FINDING_KINDS);
export type ExtensionSecurityFindingKind = z.infer<typeof extensionSecurityFindingKindSchema>;

export const EXTENSION_SECURITY_SEVERITIES = ["warn", "note"] as const;
export const extensionSecuritySeveritySchema = z.enum(EXTENSION_SECURITY_SEVERITIES);
export type ExtensionSecuritySeverity = z.infer<typeof extensionSecuritySeveritySchema>;

export const extensionSecurityFindingSchema = z
  .object({
    kind: extensionSecurityFindingKindSchema,
    level: extensionSecuritySeveritySchema,
    file: z.string(),
    line: z.number().int().nonnegative().optional(),
    text: z.string(),
  })
  .strict();
export type ExtensionSecurityFinding = z.infer<typeof extensionSecurityFindingSchema>;

export const extensionSecurityReportSchema = z
  .object({
    findings: z.array(extensionSecurityFindingSchema),
    more: z.number().int().nonnegative().optional(),
    warnCount: z.number().int().nonnegative(),
    noteCount: z.number().int().nonnegative(),
    kinds: z.array(extensionSecurityFindingKindSchema),
    recommendedSkillMode: z.literal("manual").optional(),
  })
  .strict();
export type ExtensionSecurityReport = z.infer<typeof extensionSecurityReportSchema>;

export type ExtensionSecurityScanMode = "skill" | "plugin" | "rule";

export interface ExtensionSecurityMcpConfig {
  command?: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  url?: string;
  headers?: Readonly<Record<string, string>>;
}

export const PER_FILE_KIND_LIMIT = 5;
export const PER_EXTENSION_FINDING_LIMIT = 60;
export const SNIPPET_MAX_CODEPOINTS = 160;
export const LONG_SCRIPT_LINE_LENGTH = 400;
export const MINIFIED_PAIR_WINDOW = 200;
