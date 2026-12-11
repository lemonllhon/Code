import { useEffect, useRef, useState } from "react";
import {
  DIRECTORY_RULE_INHERIT_MARKER,
  resolveWorkspaceKey,
  type RuleBatch,
  type InstructionFile,
} from "@lcode/shared";
import type { IFileService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useRuleDirectoryService, type RuleDirectory } from "./hooks/useRuleDirectoryService.js";

type Services = Map<string, IFileService>;
function MemberChoice({
  source,
  services,
  checked,
  disabled,
  onChange,
}: {
  source: RuleDirectory;
  services: Services;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  const { service, unavailable, device } = useRuleDirectoryService(source);
  const key = resolveWorkspaceKey(source);
  useEffect(() => {
    if (!unavailable) services.set(key, service);
    return () => {
      services.delete(key);
    };
  }, [services, key, service, unavailable]);
  return (
    <label className="flex items-center gap-2 wrap-anywhere text-ui-sm">
      <input
        type="checkbox"
        disabled={disabled || unavailable}
        checked={checked}
        onChange={onChange}
      />
      {source.label || source.workspacePath} · {device} · {source.workspacePath}
    </label>
  );
}
function appendRule(base: InstructionFile, text: string) {
  const eol = base.content.includes("\r\n") ? "\r\n" : "\n";
  const body =
    base.content ||
    (base.revision === null && base.automatic?.path !== base.path
      ? DIRECTORY_RULE_INHERIT_MARKER
      : "");
  const clause = `- ${text}`;
  return body.split(/\r?\n/u).includes(clause) ? body : `${body}${body ? eol : ""}${clause}${eol}`;
}
export function RuleBatchEditor({
  projectId,
  origin,
  sources,
}: {
  projectId: string;
  origin: string;
  sources: RuleDirectory[];
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const owner = useBaseWorkspaceServices().fileService;
  const endpoints = useRef<Services>(new Map()).current;
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [batch, setBatch] = useState<RuleBatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || !owner.readRuleBatch) return;
    let active = true;
    setReady(false);
    void owner.readRuleBatch({ projectId, origin }).then(
      (value) => {
        if (active) {
          setBatch(value);
          setReady(true);
        }
      },
      (e) => {
        if (active) setError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [owner, open, projectId, origin]);
  async function perform(fn: () => Promise<void>) {
    if (busy || !ready) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      try {
        setBatch(await owner.readRuleBatch!({ projectId, origin }));
      } catch (e) {
        setError(String(e));
      }
      setBusy(false);
    }
  }
  async function preview() {
    const targets: RuleBatch["targets"] = [];
    for (const source of sources.filter((s) => selected.includes(resolveWorkspaceKey(s)))) {
      const identity = resolveWorkspaceKey(source);
      const service = endpoints.get(identity);
      if (!service) throw new Error(t("ruleTargetChanged"));
      const file = await service.readInstructionFile({
        kind: "project",
        workingDirectory: source.workspacePath,
        memberRoot: source.workspacePath,
        target: "directory",
      });
      if (!file.targetId || file.pendingOperationId || file.path !== file.directoryTargetPath)
        throw new Error(t("ruleTargetChanged"));
      targets.push({
        memberId: source.memberId ?? identity,
        workspacePath: source.workspacePath,
        identity,
        deviceId: source.source?.kind === "remote" ? source.source.deviceId : undefined,
        targetId: file.targetId,
        path: file.path,
        expectedRevision: file.revision,
        operationId: crypto.randomUUID(),
        state: "unsent",
      });
    }
    if (targets.length !== selected.length || targets.length < 2)
      throw new Error(t("ruleTargetChanged"));
    setBatch(
      await owner.changeRuleBatch!(
        { projectId, origin },
        {
          type: "begin",
          batch: {
            id: crypto.randomUUID(),
            scope: { projectId, origin },
            text: text.trim(),
            revision: 0,
            targets,
          },
        },
      ),
    );
  }
  async function apply() {
    if (!batch) return;
    let current = batch;
    const issues: string[] = [];
    for (const target of batch.targets) {
      if (target.state === "saved") continue;
      const source = sources.find(
        (s) =>
          (s.memberId ?? resolveWorkspaceKey(s)) === target.memberId &&
          resolveWorkspaceKey(s) === target.identity &&
          s.workspacePath === target.workspacePath &&
          (s.source?.kind === "remote" ? s.source.deviceId : undefined) === target.deviceId,
      );
      const service = source && endpoints.get(target.identity);
      if (!service) {
        issues.push(`${target.path} · ${t("ruleTargetChanged")}`);
        continue;
      }
      const scope = {
        kind: "project",
        workingDirectory: target.workspacePath,
        memberRoot: target.workspacePath,
        target: "directory",
      } as const;
      const advance = async (state: "saved" | "sent") => {
        const next = await owner.changeRuleBatch!(
          { projectId, origin },
          {
            type: "advance",
            id: current.id,
            version: current.revision,
            operationId: target.operationId,
            state,
          },
        );
        if (!next) throw new Error(t("ruleTargetChanged"));
        current = next;
        setBatch(next);
      };
      const file = await service.readInstructionFile(scope).catch((e) => {
        issues.push(String(e));
        return null;
      });
      if (!file) continue;
      if (file.targetId !== target.targetId || file.path !== target.path) {
        issues.push(`${target.path} · ${t("ruleTargetChanged")}`);
        continue;
      }
      if (target.state === "sent") {
        const receipt = await service
          .queryInstructionOperation?.({
            scope,
            expectedPath: file.path,
            operationId: target.operationId,
          })
          .catch(() => undefined);
        if (receipt === "saved") {
          await advance("saved");
          continue;
        }
        if (receipt !== "unsent") {
          issues.push(`${target.path} · ${t("unknownRuleOutcome")}`);
          continue;
        }
      }
      if (file.revision !== target.expectedRevision) {
        issues.push(`${target.path} · ${t("ruleTargetChanged")}`);
        continue;
      }
      if (target.state === "unsent") await advance("sent");
      try {
        await service.saveInstructionFile({
          scope,
          targetId: target.targetId,
          expectedRevision: target.expectedRevision,
          expectedPath: target.path,
          content: appendRule(file, batch.text),
          operationId: target.operationId,
        });
      } catch (e) {
        issues.push(String(e));
        continue;
      }
      await advance("saved");
    }
    setError(issues.join("\n"));
  }
  return (
    <details
      className="mb-2 rounded-xl border border-card-border px-4 py-3 text-ui-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{t("batchRules")}</summary>
      {open && (
        <div className="mt-2 space-y-2">
          {sources.map((source) => {
            const key = resolveWorkspaceKey(source);
            return (
              <MemberChoice
                key={key}
                source={source}
                services={endpoints}
                checked={
                  batch
                    ? batch.targets.some((target) => target.identity === key)
                    : selected.includes(key)
                }
                disabled={!!batch || busy}
                onChange={() =>
                  setSelected((old) =>
                    old.includes(key) ? old.filter((x) => x !== key) : [...old, key],
                  )
                }
              />
            );
          })}
          {batch ? (
            <>
              <pre className="wrap-anywhere whitespace-pre-wrap">+ {batch.text}</pre>
              {batch.targets.map((target) => (
                <p key={target.operationId} className="wrap-anywhere">
                  {target.deviceId || t("localEnvironment")} · {target.path} ·{" "}
                  {t(`batch.${target.state}`)}
                </p>
              ))}
              {batch.targets.some((target) => target.state !== "saved") && (
                <Button size="sm" disabled={busy || !ready} onClick={() => void perform(apply)}>
                  {t("applyBatch")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await owner.changeRuleBatch!(
                      { projectId, origin },
                      { type: "close", id: batch.id, version: batch.revision },
                    );
                  })
                }
              >
                {t("closeBatch")}
              </Button>
            </>
          ) : (
            <>
              <Textarea
                aria-label={t("batchRules")}
                maxLength={4096}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !ready || selected.length < 2 || !text.trim()}
                onClick={() => void perform(preview)}
              >
                {t("previewBatch")}
              </Button>
            </>
          )}
          {error && (
            <p role="alert" className="whitespace-pre-wrap wrap-anywhere text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </details>
  );
}
