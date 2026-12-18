import {
  sanitizeAppSettingsForGuide,
  validateGuideSettingsPatch,
  type GuideSanitizedSettingsSnapshot,
  type GuideWritableSettingKey,
} from "@lcode/shared";
import type { ISettingService } from "./setting.js";

export interface GuideSettingsSelfCheck {
  inspect(): Promise<GuideSanitizedSettingsSnapshot>;
  applySafePatch(
    patch: Record<string, unknown>,
  ): Promise<{ appliedKeys: GuideWritableSettingKey[]; snapshot: GuideSanitizedSettingsSnapshot }>;
}

/**
 * `/guide` 受限设置自检服务封装：
 * 始终通过唯一 owner `ISettingService` 读写，并强制在读出口做脱敏投影、写入口做白名单 fail-closed 拦截与回读核验。
 */
export function createGuideSettingsSelfCheck(
  settingService: Pick<ISettingService, "get" | "update">,
): GuideSettingsSelfCheck {
  return {
    async inspect() {
      const current = await settingService.get();
      return sanitizeAppSettingsForGuide(current);
    },
    async applySafePatch(patch) {
      const validated = validateGuideSettingsPatch(patch);
      if (!validated.ok) {
        throw new Error(validated.error);
      }
      await settingService.update(validated.patch);
      const after = await settingService.get();
      return {
        appliedKeys: validated.keys,
        snapshot: sanitizeAppSettingsForGuide(after),
      };
    },
  };
}
