import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  DEFAULT_SKILL_CONFLICT_POLICY,
  skillConflictPolicySchema,
  type SkillConflictPolicy,
} from "@lcode/shared";

export function resolveSkillConflictPolicyFromConfig(
  userConfigPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): SkillConflictPolicy {
  const baseDir = env.LCODE_DATA_BASE_DIR?.trim() || env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  const targetPath = userConfigPath || join(baseDir, ".lcode", "cli", "config.json");
  try {
    const raw = JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>;
    const parsed = skillConflictPolicySchema.safeParse(raw?.skillConflictPolicy);
    return parsed.success ? parsed.data : DEFAULT_SKILL_CONFLICT_POLICY;
  } catch {
    return DEFAULT_SKILL_CONFLICT_POLICY;
  }
}
