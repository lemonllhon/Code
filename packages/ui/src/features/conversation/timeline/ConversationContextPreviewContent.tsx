import { useEffect, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import type { InstructionProjectFacts } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type {
  MemoryRecallReadoutItem,
  ProjectRuleReadoutItem,
} from "./conversationContextReadoutModel.js";
import type {
  ContextMemoryPreviewResult,
  ContextRulePreviewResult,
} from "./useConversationContextPreview.js";

function ProjectFactsPreviewBody({ facts }: { facts: InstructionProjectFacts }) {
  const { intl } = useLCodeIntl();
  return (
    <div className="space-y-2.5 text-ui-xs">
      <p className="text-foreground-subtle">
        {intl.formatMessage({ id: "chat.statusPanel.context.preview.factsIntro" })}
      </p>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border/75 bg-surface/50 px-2.5 py-1.5">
          <span className="shrink-0 text-foreground-subtle">
            {intl.formatMessage({ id: "chat.statusPanel.context.preview.factsRoot" })}
          </span>
          <code className="min-w-0 truncate font-mono font-medium text-foreground">
            {facts.root}
          </code>
        </div>
        {facts.packageManager ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/75 bg-surface/50 px-2.5 py-1.5">
            <span className="shrink-0 text-foreground-subtle">
              {intl.formatMessage({ id: "chat.statusPanel.context.preview.factsPackageManager" })}
            </span>
            <code className="font-mono font-medium text-foreground">{facts.packageManager}</code>
          </div>
        ) : null}
      </div>
      {facts.scripts.length > 0 ? (
        <div className="space-y-1">
          <div className="text-ui-xs text-foreground-subtlest">
            {intl.formatMessage({ id: "chat.statusPanel.context.preview.factsScripts" })}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {facts.scripts.map((script) => (
              <span
                key={script}
                className="rounded-md border border-border/75 bg-foreground/6 px-1.5 py-0.5 font-mono text-ui-xs text-foreground"
              >
                {script}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      {facts.files.length > 0 ? (
        <div className="space-y-1">
          <div className="text-ui-xs text-foreground-subtlest">
            {intl.formatMessage({ id: "chat.statusPanel.context.preview.factsFiles" })}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {facts.files.map((file) => (
              <span
                key={file}
                className="rounded-md border border-border/75 bg-foreground/6 px-1.5 py-0.5 font-mono text-ui-xs text-foreground"
              >
                {file}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RulePreviewHeaderContent({ rule }: { rule: ProjectRuleReadoutItem }) {
  const { intl } = useLCodeIntl();
  return (
    <div className="flex items-start justify-between gap-2">
      <span className="min-w-0 flex-1 font-mono text-ui-xs font-medium text-foreground [overflow-wrap:anywhere]">
        {rule.displayPath}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1">
        {rule.truncated ? (
          <span className="rounded bg-warning/15 px-1.5 py-0.5 text-ui-xs text-warning">
            {intl.formatMessage({ id: "chat.statusPanel.context.projectRulesTruncated" })}
          </span>
        ) : null}
        <span
          className={cn(
            "rounded px-1.5 py-0.5 text-ui-xs",
            rule.status === "loaded"
              ? "bg-success/15 text-success"
              : "bg-foreground/6 text-foreground-subtle",
          )}
        >
          {intl.formatMessage({
            id:
              rule.status === "facts"
                ? "chat.statusPanel.context.projectRulesStatusFacts"
                : "chat.statusPanel.context.projectRulesStatusLoaded",
          })}
        </span>
      </span>
    </div>
  );
}

export function MemoryPreviewHeaderContent({ item }: { item: MemoryRecallReadoutItem }) {
  const { intl } = useLCodeIntl();
  return (
    <div className="space-y-1">
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 flex-1 text-ui-sm font-medium leading-snug text-foreground [overflow-wrap:anywhere]">
          {item.title}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1">
          {item.type ? (
            <span className="rounded bg-foreground/6 px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: `chat.statusPanel.context.memoryType.${item.type}` })}
            </span>
          ) : null}
          <span
            className={cn(
              "rounded px-1.5 py-0.5 text-ui-xs",
              item.muted
                ? "bg-warning/15 text-warning"
                : item.historical
                  ? "bg-foreground/6 text-foreground-subtle"
                  : "bg-success/15 text-success",
            )}
          >
            {intl.formatMessage({
              id: item.muted
                ? "chat.statusPanel.context.preview.memoryMutedBadge"
                : item.historical
                  ? "chat.statusPanel.context.memoryHistory"
                  : "chat.statusPanel.context.preview.memoryActiveBadge",
            })}
          </span>
        </span>
      </div>
      <div className="truncate font-mono text-ui-xs text-foreground-subtlest">{item.filename}</div>
    </div>
  );
}

export function RulePreviewBody({
  rule,
  active,
  loadRulePreview,
}: {
  rule: ProjectRuleReadoutItem;
  active: boolean;
  loadRulePreview?: (rule: ProjectRuleReadoutItem) => Promise<ContextRulePreviewResult>;
}) {
  const { intl } = useLCodeIntl();
  const ruleRef = useRef(rule);
  ruleRef.current = rule;
  // 原因：运行态每次流式 delta 都会重建 ProjectRuleReadoutItem 对象引用；
  // 此前 effect 依赖整个 rule 对象，导致每帧重跑并先 setState("loading") 再从缓存回填，形成高频闪烁。
  // 修复依据：仅按稳定内容键（路径 + revision 或 facts 标识）触发加载，键未变时不重置为 loading。
  const ruleCacheKey =
    rule.status === "facts"
      ? `facts:${rule.key}:${rule.facts?.root ?? ""}:${rule.facts?.scripts.length ?? 0}:${rule.facts?.files.length ?? 0}`
      : `file:${rule.rawPath ?? ""}::${rule.revision ?? ""}`;
  const loadedKeyRef = useRef<string | null>(
    rule.status === "facts" && rule.facts ? ruleCacheKey : null,
  );
  const [state, setState] = useState<
    { status: "idle" | "loading" } | { status: "ready"; result: ContextRulePreviewResult }
  >(() =>
    rule.status === "facts" && rule.facts
      ? { status: "ready", result: { kind: "facts", facts: rule.facts } }
      : { status: "idle" },
  );

  useEffect(() => {
    if (!active) return;
    if (loadedKeyRef.current === ruleCacheKey) return;
    const latestRule = ruleRef.current;
    if (latestRule.status === "facts") {
      loadedKeyRef.current = ruleCacheKey;
      setState({
        status: "ready",
        result: latestRule.facts
          ? { kind: "facts", facts: latestRule.facts }
          : { kind: "unavailable" },
      });
      return;
    }
    if (!loadRulePreview) {
      loadedKeyRef.current = ruleCacheKey;
      setState({ status: "ready", result: { kind: "unavailable" } });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    void loadRulePreview(latestRule).then((result) => {
      if (cancelled) return;
      loadedKeyRef.current = ruleCacheKey;
      setState({ status: "ready", result });
    });
    return () => {
      cancelled = true;
    };
  }, [active, loadRulePreview, ruleCacheKey]);

  if (state.status !== "ready") {
    return (
      <div role="status" className="flex items-center gap-2 py-2 text-ui-xs text-foreground-subtle">
        <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
        <span>{intl.formatMessage({ id: "chat.statusPanel.context.preview.loading" })}</span>
      </div>
    );
  }

  const { result } = state;
  if (result.kind === "facts") return <ProjectFactsPreviewBody facts={result.facts} />;
  if (result.kind === "unavailable") {
    return (
      <p className="text-ui-xs text-foreground-subtle">
        {intl.formatMessage({ id: "chat.statusPanel.context.preview.unavailable" })}
      </p>
    );
  }
  if (result.kind === "error") {
    return (
      <p className="text-ui-xs text-destructive">
        {intl.formatMessage(
          { id: "chat.statusPanel.context.preview.loadFailed" },
          { message: result.message },
        )}
      </p>
    );
  }
  if (result.empty) {
    return (
      <p className="text-ui-xs text-foreground-subtle">
        {intl.formatMessage({ id: "chat.statusPanel.context.preview.empty" })}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {rule.truncated || result.truncated ? (
        <div className="rounded-md border-l-2 border-warning/70 bg-warning/10 px-2.5 py-1.5 text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: "chat.statusPanel.context.preview.truncatedNotice" })}
        </div>
      ) : null}
      <pre className="m-0 font-mono text-ui-xs leading-5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
        {result.content}
      </pre>
    </div>
  );
}

export function MemoryPreviewBody({
  item,
  active,
  loadMemoryPreview,
}: {
  item: MemoryRecallReadoutItem;
  active: boolean;
  loadMemoryPreview?: (item: MemoryRecallReadoutItem) => Promise<ContextMemoryPreviewResult>;
}) {
  const { intl } = useLCodeIntl();
  const itemRef = useRef(item);
  itemRef.current = item;
  // 原因：同 RulePreviewBody，运行态流式 delta 重建 item 对象引用会反复把已加载正文打回 loading。
  // 修复依据：以 [previewTurnId, filename] 为稳定缓存键，仅键变化或首次打开时拉取。
  const memoryCacheKey = JSON.stringify([item.previewTurnId ?? "", item.filename]);
  const loadedKeyRef = useRef<string | null>(null);
  const [state, setState] = useState<
    { status: "idle" | "loading" } | { status: "ready"; result: ContextMemoryPreviewResult }
  >({ status: "idle" });

  useEffect(() => {
    if (!active) return;
    if (loadedKeyRef.current === memoryCacheKey) return;
    if (!loadMemoryPreview) {
      loadedKeyRef.current = memoryCacheKey;
      setState({ status: "ready", result: { kind: "fallback", reason: "unavailable" } });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    void loadMemoryPreview(itemRef.current).then((result) => {
      if (cancelled) return;
      loadedKeyRef.current = memoryCacheKey;
      setState({ status: "ready", result });
    });
    return () => {
      cancelled = true;
    };
  }, [active, loadMemoryPreview, memoryCacheKey]);

  const descriptionText =
    item.description?.trim() ||
    (state.status === "ready" && state.result.kind === "body"
      ? state.result.description?.trim()
      : undefined);

  return (
    <div className="space-y-2.5">
      {descriptionText ? (
        <p className="rounded-r-md border-l-2 border-border-hover bg-surface/50 px-2.5 py-1.5 text-ui-xs leading-5 text-foreground-subtle [overflow-wrap:anywhere]">
          {descriptionText}
        </p>
      ) : null}
      {state.status !== "ready" ? (
        <div
          role="status"
          className="flex items-center gap-2 py-1 text-ui-xs text-foreground-subtle"
        >
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          <span>{intl.formatMessage({ id: "chat.statusPanel.context.preview.loading" })}</span>
        </div>
      ) : state.result.kind === "body" ? (
        state.result.empty ? (
          !descriptionText ? (
            <p className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: "chat.statusPanel.context.preview.empty" })}
            </p>
          ) : null
        ) : (
          <div className="space-y-2">
            {state.result.truncated ? (
              <div className="rounded-md border-l-2 border-warning/70 bg-warning/10 px-2.5 py-1.5 text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "chat.statusPanel.context.preview.truncatedNotice" })}
              </div>
            ) : null}
            <pre className="m-0 font-mono text-ui-xs leading-5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
              {state.result.body}
            </pre>
          </div>
        )
      ) : state.result.kind === "fallback" ? (
        <p className="rounded-lg border border-dashed border-border-hover/75 bg-surface/40 px-2.5 py-2 text-ui-xs leading-4.5 text-foreground-subtle">
          {intl.formatMessage({
            id:
              state.result.reason === "remote"
                ? "chat.statusPanel.context.preview.memoryRemoteFallback"
                : "chat.statusPanel.context.preview.memoryUnavailableFallback",
          })}
        </p>
      ) : (
        <p className="text-ui-xs text-destructive">
          {intl.formatMessage(
            { id: "chat.statusPanel.context.preview.loadFailed" },
            { message: state.result.message },
          )}
        </p>
      )}
    </div>
  );
}
