import { useEffect, useRef } from "react";
import { broadcastSkillsChanged } from "../model/skillsInvalidation.js";
import { invalidateDeferredDraftSessionForSkillChange } from "../model/lcodeDraftSkillInvalidation.js";
import { toast } from "@/components/ui/toast.js";
import type { ISkillsService, ILCodeSessionService, IBroadcastService } from "@lcode/services";
import type { SkillCategoryAction, SkillCategoryState } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

interface Props {
  workspacePath: string | null;
  workspaceIdentity?: string;
  service: ISkillsService;
  categories?: SkillCategoryState;
  refresh: () => Promise<void>;
  lcodeSessionService: ILCodeSessionService;
  broadcastService?: IBroadcastService;
  originId: string;
  refreshCreatedSkill: () => Promise<void>;
  resetFilter: (removedId?: string) => void;
}
export function useSkillCategoryActions({
  workspacePath,
  workspaceIdentity,
  service,
  categories,
  refresh,
  refreshCreatedSkill,
  lcodeSessionService,
  broadcastService,
  originId,
  resetFilter,
}: Props) {
  const { intl } = useLCodeIntl();
  const pending = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  if (!workspacePath || !categories || !service.updateCategories) return undefined;
  return async (action: SkillCategoryAction): Promise<string | null> => {
    const t = (id: string) => intl.formatMessage({ id: "settings." + id });
    if (pending.current) return t("skillCategories.busy");
    if (!active.current || !service.updateCategories) return t("skillCategories.readOnly");
    pending.current = true;
    try {
      await service.updateCategories({
        workspacePath,
        workspaceIdentity,
        expectedRevision: categories.revision,
        action,
      });
    } catch (error) {
      pending.current = false;
      const message = error instanceof Error ? error.message : String(error);
      if (/skillCategories\.(stale|unknown|skillNotFound)/u.test(message)) {
        if (active.current) await refresh();
        return t("skillCategories.stale");
      }
      if (message.includes("skillCategories.duplicate")) return t("skillForms.duplicate");
      if (message.includes("skillCategories.limit")) return t("skillForms.limit");
      if (message.includes("skillCategories.sharedRoot")) return t("skillCategories.sharedRoot");
      if (message.includes("skillCategories.exists")) return t("skillCategories.exists");
      if (message.includes("skillCategories.modeConflict"))
        return t("skillCategories.modeConflict");
      return t("skillForms.failure");
    }
    try {
      if (action.type === "createSkill") {
        await invalidateDeferredDraftSessionForSkillChange({
          lcodeSessionService,
          broadcastService,
          originId,
          workspacePath,
          workspaceIdentity,
          reason: "settings-skill-create",
        });
        if (active.current) {
          resetFilter();
          toast(
            intl.formatMessage({ id: "settings.skillCategories.created" }, { name: action.name }),
          );
          await refreshCreatedSkill();
        }
      } else {
        broadcastSkillsChanged(broadcastService, workspaceIdentity, originId);
        if (active.current) {
          if (action.type === "delete") resetFilter(action.id);
          await refresh();
        }
      }
    } catch {
      // Host 已确认写入，刷新失败不能提示用户重复创建。
      logger.warn("[skills] failed to refresh after category change");
    } finally {
      pending.current = false;
    }
    return null;
  };
}
