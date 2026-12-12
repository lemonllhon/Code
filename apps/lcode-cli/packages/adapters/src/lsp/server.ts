import type { LspServer } from "@lcode/shared";

export interface InstalledLspServer extends LspServer {
  tsserverPath?: string;
  reuse?: boolean;
  basedpyright?: boolean;
  initializationOptions?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  environment?: Record<string, string>;
  prepare?: (workspaceRoot: string) => Promise<{
    args: string[];
    cwd?: string;
    environment?: Record<string, string>;
    cleanup: () => Promise<void>;
  }>;
  waitForRust?: boolean;
  heavy?: boolean;
}

export function sectionSettings(settings: InstalledLspServer["settings"], section: unknown) {
  if (!settings) return null;
  if (section == null || section === "") return settings;
  if (typeof section !== "string") return null;
  let value: unknown = settings;
  for (const key of section.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return null;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
