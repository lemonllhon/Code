import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, Loader2, Lock, ShieldBan, Unlock } from "lucide-react";
import type { ProjectMemoryFileSummary } from "@lcode/services";
import { TID_SETTINGS_MEMORY_PREVIEW } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { WorkspaceEditorButtonGroup } from "@/features/file-explorer/WorkspaceEditorButtonGroup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatMemoryUpdatedAt } from "./memoryUpdatedAt.js";

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "error"; message: string };

interface ParsedMemoryFrontmatter {
  type?: string;
  description?: string;
  body: string;
}

/** 轻量拆解标准 YAML frontmatter，便于预览头部呈现语义摘要，正文保持原文只读展示。 */
function parseMemoryFrontmatter(content: string): ParsedMemoryFrontmatter {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { body: content };
  }
  const endIndex = normalized.indexOf("\n---\n", 4);
  if (endIndex < 0) {
    return { body: content };
  }
  const header = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 5).replace(/^\n+/, "");
  let type: string | undefined;
  let description: string | undefined;
  for (const line of header.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const rawValue = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!rawValue) continue;
    if (key === "type") type = rawValue;
    else if (key === "description") description = rawValue;
  }
  return { type, description, body };
}

export function MemoryFilePreviewPane({
  workspaceId,
  file,
  now,
  locked,
  recall7d,
  recall30d,
  refreshVersion,
  readMemoryFile,
  onToggleLock,
  onRejectFile,
}: {
  workspaceId: string;
  file: ProjectMemoryFileSummary | undefined;
  now: number;
  locked: boolean;
  recall7d: number;
  recall30d: number;
  refreshVersion: number;
  readMemoryFile?: (input: {
    workspaceId: string;
    fileName: string;
  }) => Promise<{ content: string; updatedAt: number }>;
  onToggleLock?: (fileName: string, locked: boolean) => Promise<void>;
  onRejectFile?: (fileName: string) => Promise<void>;
}) {
  const { intl, locale } = useLCodeIntl();
  const requestIdRef = useRef(0);
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });

  useEffect(() => {
    if (!file || !readMemoryFile) {
      requestIdRef.current += 1;
      setPreview({ status: "idle" });
      return;
    }
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setPreview({ status: "loading" });
    void readMemoryFile({ workspaceId, fileName: file.name })
      .then((result) => {
        if (requestIdRef.current !== requestId) return;
        setPreview({ status: "ready", content: result.content });
      })
      .catch((error: unknown) => {
        if (requestIdRef.current !== requestId) return;
        setPreview({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      requestIdRef.current += 1;
    };
  }, [file?.name, readMemoryFile, refreshVersion, workspaceId]);

  const parsed = useMemo(
    () => (preview.status === "ready" ? parseMemoryFrontmatter(preview.content) : null),
    [preview],
  );

  return (
    <div
      data-testid={TID_SETTINGS_MEMORY_PREVIEW}
      className="flex min-h-72 min-w-0 flex-col overflow-hidden rounded-xl border border-card-border bg-card lg:max-h-120"
    >
      {!file ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ui-sm text-foreground-subtle">
          <FileText className="size-5 text-foreground-subtlest" aria-hidden="true" />
          <p>{intl.formatMessage({ id: "settings.memory.viewer.previewPlaceholder" })}</p>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-2.5 border-b border-border/70 bg-surface/35 px-4 py-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="min-w-0 break-all font-mono text-ui-base font-medium text-foreground">
                  {file.name}
                </span>
                {file.kind === "index" ? (
                  <SettingsStatusBadge tone="neutral" shape="pill">
                    {intl.formatMessage({ id: "settings.memory.viewer.indexBadge" })}
                  </SettingsStatusBadge>
                ) : null}
                {parsed?.type ? (
                  <SettingsStatusBadge tone="neutral" shape="pill">
                    {parsed.type}
                  </SettingsStatusBadge>
                ) : null}
                {locked ? (
                  <SettingsStatusBadge tone="brand" shape="pill">
                    {intl.formatMessage({ id: "settings.memory.governance.lockedBadge" })}
                  </SettingsStatusBadge>
                ) : null}
              </div>
              <p className="text-ui-xs text-foreground-subtle">
                {formatMemoryUpdatedAt({
                  formatMessage: intl.formatMessage,
                  locale,
                  now,
                  updatedAt: file.updatedAt,
                })}
                {recall30d > 0
                  ? ` · ${intl.formatMessage(
                      { id: "settings.memory.viewer.previewRecallMeta" },
                      { d7: recall7d, d30: recall30d },
                    )}`
                  : ""}
              </p>
              {parsed?.description ? (
                <p className="text-ui-sm text-foreground-subtle [overflow-wrap:anywhere]">
                  {parsed.description}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {file.kind !== "index" && onToggleLock ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={intl.formatMessage({
                    id: locked
                      ? "settings.memory.governance.unlock"
                      : "settings.memory.governance.lock",
                  })}
                  title={intl.formatMessage({
                    id: locked
                      ? "settings.memory.governance.unlock"
                      : "settings.memory.governance.lock",
                  })}
                  onClick={() => void onToggleLock(file.name, !locked)}
                >
                  {locked ? (
                    <Unlock className="mr-1 size-3.5" aria-hidden="true" />
                  ) : (
                    <Lock className="mr-1 size-3.5" aria-hidden="true" />
                  )}
                  {intl.formatMessage({
                    id: locked
                      ? "settings.memory.governance.unlockShort"
                      : "settings.memory.governance.lockShort",
                  })}
                </Button>
              ) : null}
              {file.kind !== "index" && onRejectFile ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void onRejectFile(file.name)}
                >
                  <ShieldBan className="mr-1 size-3.5" aria-hidden="true" />
                  {intl.formatMessage({ id: "settings.memory.governance.rejectFile" })}
                </Button>
              ) : null}
              <WorkspaceEditorButtonGroup workspaceAbsPath={file.path} />
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-surface/25 p-4">
            {!readMemoryFile ? (
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.memory.viewer.previewUnavailable" })}
              </p>
            ) : preview.status === "loading" ? (
              <div
                role="status"
                className="flex items-center gap-2 text-ui-sm text-foreground-subtle"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                <span>{intl.formatMessage({ id: "settings.memory.viewer.previewLoading" })}</span>
              </div>
            ) : preview.status === "error" ? (
              <SettingsNotice tone="destructive" surface="inset" role="alert">
                {preview.message}
              </SettingsNotice>
            ) : preview.status === "ready" ? (
              (parsed?.body ?? preview.content).trim().length === 0 ? (
                <p className="text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.memory.viewer.previewEmpty" })}
                </p>
              ) : (
                <pre className="m-0 overflow-x-auto font-mono text-ui-sm leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
                  {parsed?.body || preview.content}
                </pre>
              )
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
