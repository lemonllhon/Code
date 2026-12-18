import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { History, MessageSquarePlus, RotateCcw, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import type { CodeCommentRange } from "@/features/conversation/model/codeCommentContext.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  buildSandboxedArtifactSrcDoc,
  formatArtifactAnchorSelection,
  parseArtifactAnchorMessage,
  recordArtifactVersion,
  resolveVisualArtifactKind,
  type ArtifactElementAnchor,
  type ArtifactVersionEntry,
} from "./model/artifactWorkbenchState.js";

export interface ArtifactCodeCommentSubmit {
  range: CodeCommentRange;
  selectedText: string;
  comment: string;
}

export interface VisualArtifactWorkbenchProps {
  title: string;
  content: string;
  sourcePath?: string;
  language?: string;
  onSubmitCodeComment?: (params: ArtifactCodeCommentSubmit) => void;
}

export function VisualArtifactWorkbench({
  title,
  content,
  sourcePath,
  language,
  onSubmitCodeComment,
}: VisualArtifactWorkbenchProps) {
  const { intl } = useLCodeIntl();
  const instanceNonce = useId();
  const sourceKey = sourcePath ?? title;
  const kind = useMemo(
    () => resolveVisualArtifactKind(sourcePath, language, content),
    [content, language, sourcePath],
  );

  const [historyByKey, setHistoryByKey] = useState<{
    key: string;
    versions: ArtifactVersionEntry[];
  }>(() => ({
    key: sourceKey,
    versions: recordArtifactVersion([], content),
  }));
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [pendingAnchor, setPendingAnchor] = useState<ArtifactElementAnchor | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setHistoryByKey((prev) => {
      if (prev.key !== sourceKey) {
        return { key: sourceKey, versions: recordArtifactVersion([], content) };
      }
      return { key: sourceKey, versions: recordArtifactVersion(prev.versions, content) };
    });
    setSelectedVersion(null);
    setPendingAnchor(null);
  }, [content, sourceKey]);

  const versions = useMemo(() => {
    if (historyByKey.key !== sourceKey) {
      return recordArtifactVersion([], content);
    }
    return historyByKey.versions;
  }, [content, historyByKey, sourceKey]);

  const latestVersion = versions.at(-1) ?? { version: 1, hash: "", content };
  const activeVersion = useMemo(() => {
    if (selectedVersion === null) return latestVersion;
    return versions.find((item) => item.version === selectedVersion) ?? latestVersion;
  }, [latestVersion, selectedVersion, versions]);
  const isViewingHistory = activeVersion.version !== latestVersion.version;

  const canAnnotate = Boolean(onSubmitCodeComment);
  const effectiveAnnotateMode = annotateMode && canAnnotate;

  const srcDoc = useMemo(
    () =>
      buildSandboxedArtifactSrcDoc({
        content: activeVersion.content,
        kind,
        annotateMode: effectiveAnnotateMode,
        nonce: instanceNonce,
      }),
    [activeVersion.content, effectiveAnnotateMode, instanceNonce, kind],
  );

  useEffect(() => {
    if (!effectiveAnnotateMode) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const anchor = parseArtifactAnchorMessage(event.data, instanceNonce);
      if (!anchor) return;
      setPendingAnchor(anchor);
      setCommentDraft("");
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [effectiveAnnotateMode, instanceNonce]);

  const handleSubmitAnchor = useCallback(() => {
    if (!pendingAnchor || !onSubmitCodeComment) return;
    const trimmed = commentDraft.trim();
    if (!trimmed) return;
    onSubmitCodeComment({
      range: { startLine: 1, endLine: 1 },
      selectedText: formatArtifactAnchorSelection(pendingAnchor),
      comment: trimmed,
    });
    setPendingAnchor(null);
    setCommentDraft("");
  }, [commentDraft, onSubmitCodeComment, pendingAnchor]);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="visual-artifact-workbench"
      data-artifact-kind={kind}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-ui-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded bg-background px-1.5 py-0.5 font-medium uppercase text-foreground-subtle">
            <ShieldCheck className="size-3.5 text-emerald-500" aria-hidden="true" />
            {kind} · {intl.formatMessage({ id: "preview.artifact.sandboxBadge" })}
          </span>
          <div
            className="flex items-center gap-1"
            role="group"
            aria-label={intl.formatMessage({ id: "preview.artifact.versionLabel" })}
          >
            <History className="size-3.5 text-foreground-subtlest" aria-hidden="true" />
            {versions.map((item) => {
              const selected = item.version === activeVersion.version;
              return (
                <button
                  key={item.version}
                  type="button"
                  onClick={() =>
                    setSelectedVersion(item.version === latestVersion.version ? null : item.version)
                  }
                  className={`rounded px-1.5 py-0.5 text-ui-xs transition-colors ${
                    selected
                      ? "bg-primary text-primary-foreground"
                      : "text-foreground-subtle hover:bg-background"
                  }`}
                  data-testid={`artifact-version-v${item.version}`}
                >
                  v{item.version}
                </button>
              );
            })}
          </div>
          {isViewingHistory ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-ui-xs"
              onClick={() => setSelectedVersion(null)}
            >
              <RotateCcw className="size-3" />
              {intl.formatMessage({ id: "preview.artifact.returnLatest" })}
            </Button>
          ) : null}
        </div>
        <Button
          type="button"
          variant={effectiveAnnotateMode ? "default" : "outline"}
          size="sm"
          className="h-7 px-2 text-ui-xs"
          disabled={!canAnnotate}
          aria-pressed={effectiveAnnotateMode}
          title={
            canAnnotate
              ? undefined
              : intl.formatMessage({ id: "preview.artifact.annotateUnavailable" })
          }
          onClick={() => {
            setAnnotateMode((prev) => !prev);
            setPendingAnchor(null);
          }}
          data-testid="artifact-annotate-toggle"
        >
          <MessageSquarePlus className="size-3.5" />
          {intl.formatMessage({
            id: effectiveAnnotateMode
              ? "preview.artifact.annotateActive"
              : "preview.artifact.annotate",
          })}
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <iframe
          ref={iframeRef}
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          className="h-full w-full border-0 bg-background"
          data-testid="visual-artifact-iframe"
        />
      </div>

      {pendingAnchor ? (
        <div
          className="border-t border-border bg-surface p-3 text-ui-xs"
          data-testid="artifact-anchor-composer"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="min-w-0 truncate font-mono text-foreground-subtle">
              <span className="mr-1.5 font-sans font-medium text-foreground">
                {intl.formatMessage({ id: "preview.artifact.anchorLabel" })}:
              </span>
              {formatArtifactAnchorSelection(pendingAnchor)}
            </div>
            <button
              type="button"
              aria-label={intl.formatMessage({ id: "preview.artifact.cancel" })}
              onClick={() => setPendingAnchor(null)}
              className="rounded p-1 text-foreground-subtlest hover:bg-background hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={commentDraft}
              onChange={(event) => setCommentDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  handleSubmitAnchor();
                } else if (event.key === "Escape") {
                  setPendingAnchor(null);
                }
              }}
              placeholder={intl.formatMessage({ id: "preview.artifact.commentPlaceholder" })}
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-ui-xs text-foreground outline-none focus:border-primary"
              data-testid="artifact-anchor-input"
            />
            <Button
              type="button"
              size="sm"
              className="h-8 px-3 text-ui-xs"
              disabled={!commentDraft.trim()}
              onClick={handleSubmitAnchor}
              data-testid="artifact-anchor-submit"
            >
              {intl.formatMessage({ id: "preview.artifact.sendToChat" })}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
