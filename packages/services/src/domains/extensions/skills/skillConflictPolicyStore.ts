import {
  DEFAULT_SKILL_CONFLICT_POLICY,
  normalizeSkillConflictNameKey,
  skillConflictPolicySchema,
  type SkillConflictPolicy,
} from "@lcode/shared";
import { getUserCliConfigPath } from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import {
  readConfigDocument,
  updateConfigDocument,
} from "#src/domains/extensions/remote-sync/configDocument.js";

function sanitizePolicy(raw: unknown): SkillConflictPolicy {
  const parsed = skillConflictPolicySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      strategy: DEFAULT_SKILL_CONFLICT_POLICY.strategy,
      preferredPaths: {},
    };
  }
  const normalizedPreferred: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.data.preferredPaths)) {
    const normalizedKey = normalizeSkillConflictNameKey(key);
    const trimmedValue = value.trim().replaceAll("\\", "/");
    if (normalizedKey && trimmedValue) {
      normalizedPreferred[normalizedKey] = trimmedValue;
    }
  }
  return {
    strategy: parsed.data.strategy,
    preferredPaths: normalizedPreferred,
  };
}

export async function readSkillConflictPolicy(): Promise<SkillConflictPolicy> {
  const doc = await readConfigDocument(getUserCliConfigPath()).catch(() => ({}));
  return sanitizePolicy((doc as Record<string, unknown>).skillConflictPolicy);
}

export async function writeSkillConflictPolicy(
  policy: SkillConflictPolicy,
): Promise<SkillConflictPolicy> {
  const next = sanitizePolicy(policy);
  await updateConfigDocument(getUserCliConfigPath(), (current) => {
    const updated: Record<string, unknown> = { ...current };
    const isDefault =
      next.strategy === DEFAULT_SKILL_CONFLICT_POLICY.strategy &&
      Object.keys(next.preferredPaths).length === 0;
    if (isDefault) {
      delete updated.skillConflictPolicy;
    } else {
      updated.skillConflictPolicy = next;
    }
    return updated;
  });
  return next;
}
