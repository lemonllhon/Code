import { useEffect, useState } from "react";
import type { IFileService } from "@lcode/services";
import type { InstructionFile, InstructionFileScope } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function PromptRuleEditor({
  service,
  directory,
  openGenerator,
}: {
  service: IFileService;
  directory?: string;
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
    <section className="min-w-0 space-y-3" aria-label="AGENTS.md">
      <h3 className="text-ui-lg font-medium">AGENTS.md</h3>
      {file && (
        <>
          <p className="break-all text-ui-sm text-foreground-subtle font-mono">{file.path}</p>
          {file.revision === null && (
            <p className="text-ui-sm text-foreground-subtle">{t("noFile")}</p>
          )}
          <Textarea
            aria-label="AGENTS.md"
            className="min-h-56 rounded-lg font-mono"
            value={draft}
            maxLength={131072}
            onChange={(event) => setDraft(event.target.value)}
            disabled={saving}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => void save()}
              disabled={saving || (file.revision !== null && file.content === draft)}
            >
              {file.revision === null
                ? t("createRules")
                : intl.formatMessage({ id: "common.save" })}
            </Button>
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
    </section>
  );
}
