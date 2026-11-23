import { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import type { IFileService } from "@lcode/services";
import type { InstructionFile, InstructionFileScope } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function PromptRuleEditor({
  service,
  directory,
  sharedRules = false,
  automaticPreview = false,
  openGenerator,
}: {
  service: IFileService;
  directory?: string;
  sharedRules?: boolean;
  automaticPreview?: boolean;
  openGenerator?: () => boolean;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [read, setRead] = useState<{ service: IFileService; file: InstructionFile }>();
  const file = read?.service === service ? read.file : undefined;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [load, setLoad] = useState(0);
  const [editing, setEditing] = useState(!automaticPreview);
  const automatic = automaticPreview && !editing ? file?.automatic : undefined;
  const previewFacts = automatic?.facts;
  const scope: InstructionFileScope = directory
    ? { kind: "project", workingDirectory: directory }
    : { kind: "personal" };
  useEffect(() => {
    const requested: InstructionFileScope = directory
      ? { kind: "project", workingDirectory: directory }
      : { kind: "personal" };
    let current = true;
    void Promise.resolve()
      .then(() => service.readInstructionFile(requested))
      .then(
        (result) => {
          if (!current) return;
          setRead({ service, file: result });
          setDraft((previous) => (load === 0 ? result.content : previous));
        },
        (cause: unknown) => {
          if (current) setError(String(cause));
        },
      );
    return () => {
      current = false;
    };
  }, [service, directory, load]);

  async function save() {
    if (!file) return;
    setSaving(true);
    setError("");
    try {
      const saved = await service.saveInstructionFile({
        scope,
        expectedPath: file.path,
        expectedRevision: file.revision,
        content: draft,
      });
      setRead({ service, file: saved });
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className="min-w-0 rounded-xl border border-card-border bg-card"
      aria-label="AGENTS.md"
    >
      <header className="flex min-w-0 items-start gap-3 border-b border-border px-4 py-3">
        <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-foreground-subtle" />
        <div className="min-w-0 space-y-1">
          <h3 className="text-ui-base font-semibold font-mono">AGENTS.md</h3>
          <p className="text-ui-sm text-foreground-subtle">
            {t(directory ? "projectRulesHint" : "personalRulesHint")}
          </p>
          {sharedRules && (
            <p className="text-ui-sm text-foreground-subtle">{t("sharedWorkspaceRules")}</p>
          )}
          {file && (
            <p className="wrap-anywhere text-ui-sm text-foreground-subtle font-mono">
              {automatic?.path ?? file.path}
            </p>
          )}
        </div>
      </header>
      <div className="space-y-3 p-4">
        {file && !editing && (
          <div className="space-y-2">
            <p className="text-ui-sm text-foreground-subtle">
              {t(`ruleStatus.${automatic?.status ?? (file.revision ? "loaded" : "missing")}`)}
            </p>
            {previewFacts && (
              <ul className="flex flex-wrap gap-x-3 gap-y-1 text-ui-xs text-foreground-subtle font-mono">
                <li className="basis-full wrap-anywhere">{previewFacts.root}</li>
                {previewFacts.packageManager && <li>{previewFacts.packageManager}</li>}
                {previewFacts.files.map((name) => (
                  <li key={`file:${name}`}>{name}</li>
                ))}
                {previewFacts.scripts.map((name) => (
                  <li key={`script:${name}`}>{name}</li>
                ))}
              </ul>
            )}
            {file.revision && (!automatic || automatic.path === file.path) && (
              <details className="text-ui-sm">
                <summary className="cursor-pointer">{t("viewRulesFile")}</summary>
                <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere font-mono">
                  {file.content}
                </pre>
              </details>
            )}
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              {t("editRulesFile")}
            </Button>
          </div>
        )}
        {file && editing && (
          <>
            {file.revision === null && (
              <p className="text-ui-sm text-foreground-subtle">{t("noFile")}</p>
            )}
            <Textarea
              aria-label="AGENTS.md"
              className="h-72 min-h-56 field-sizing-fixed resize-y rounded-lg font-mono"
              value={draft}
              maxLength={131072}
              onChange={(event) => setDraft(event.target.value)}
              disabled={saving}
            />
            <div className="flex flex-wrap justify-end gap-2">
              {file.revision === null && openGenerator && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (!openGenerator()) setError(t("generateNeedsProject"));
                  }}
                >
                  {t("generate")}
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => void save()}
                disabled={saving || (file.revision !== null && file.content === draft)}
              >
                {file.revision === null ? t("createRules") : t("saveRules")}
              </Button>
            </div>
          </>
        )}
        {!file && !error && (
          <p role="status" className="text-ui-sm">
            {t("loading")}
          </p>
        )}
        {error && (
          <div className="space-y-2">
            <p role="alert" className="break-words text-ui-sm text-destructive">
              {error}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setError("");
                setLoad((value) => value + 1);
              }}
            >
              {t("reload")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
