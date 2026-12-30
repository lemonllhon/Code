import { useEffect, useRef, useState } from "react";
import type { IBroadcastService, ILCodeSessionService, ISkillsService } from "@lcode/services";
import { resolveSkillUsageMode, type SkillSummary, type SkillUsageMode } from "@lcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { invalidateDeferredDraftSessionForSkillChange } from "../model/lcodeDraftSkillInvalidation.js";

interface Props {
  workspacePath: string | null;
  workspaceIdentity?: string;
  service: ISkillsService;
  lcodeSessionService: ILCodeSessionService;
  broadcastService?: IBroadcastService;
  originId: string;
  refresh: () => Promise<void>;
  setError: (message: string | null) => void;
}

type Change =
  | { type: "single"; skillId: string; mode: SkillUsageMode }
  | { type: "reset"; scope: "user" | "workspace"; skills: readonly SkillSummary[] };

function resetErrorId(message: string) {
  if (/skillModes\.(stale|scope)/u.test(message)) return "settings.skills.reset.stale";
  if (message.includes("skillModes.projectOverride")) return "settings.skills.reset.override";
  if (message.includes("skillModes.invalidConfig")) return "settings.skills.reset.invalid";
  return "settings.skills.reset.failed";
}

export function useSkillModeActions({
  workspacePath,
  workspaceIdentity,
  service,
  lcodeSessionService,
  broadcastService,
  originId,
  refresh,
  setError,
}: Props) {
  const { intl } = useLCodeIntl();
  const [pending, setPending] = useState<Change["type"] | null>(null);
  const writing = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  async function apply(change: Change) {
    if (!workspacePath || writing.current || !active.current) return;
    writing.current = true;
    setPending(change.type);
    setError(null);
    const target = { workspacePath, workspaceIdentity };
    try {
      let changed: number | undefined;
      if (change.type === "reset") {
        const result = await service.resetModes({
          ...target,
          scope: change.scope,
          skills: change.skills.map((skill) => ({
            skillId: skill.id,
            mode: resolveSkillUsageMode({ mode: skill.mode, enable: skill.enabled }),
          })),
        });
        changed = result.changed;
      } else {
        await service.setMode({ ...target, skillId: change.skillId, mode: change.mode });
      }
      // 原工作区仍需收到已完成的修改通知，切换范围后不在新页面显示旧请求的结果。
      if (changed !== 0) {
        await invalidateDeferredDraftSessionForSkillChange({
          ...target,
          lcodeSessionService,
          broadcastService,
          originId,
          reason: "settings-skill-mode",
        });
      }
      if (!active.current) return;
      await refresh();
      if (active.current && changed !== undefined) {
        toast(
          intl.formatMessage(
            { id: changed ? "settings.skills.reset.done" : "settings.skills.reset.unchanged" },
            { count: changed },
          ),
        );
      }
    } catch (error) {
      if (!active.current) return;
      const message = error instanceof Error ? error.message : String(error);
      setError(
        change.type === "reset" ? intl.formatMessage({ id: resetErrorId(message) }) : message,
      );
    } finally {
      writing.current = false;
      if (active.current) setPending(null);
    }
  }

  return {
    modeChangePending: pending !== null,
    resetting: pending === "reset",
    setMode: (skillId: string, mode: SkillUsageMode) => apply({ type: "single", skillId, mode }),
    resetModes: (scope: "user" | "workspace", skills: readonly SkillSummary[]) =>
      apply({ type: "reset", scope, skills }),
  };
}
