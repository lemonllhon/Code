import { useEffect, useState } from "react";
import type { IFileService } from "@lcode/services";
import type { InstructionFile, InstructionFileScope } from "@lcode/shared";

export function usePromptRuleFile(service?: IFileService, directory?: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    service: IFileService;
    directory?: string;
    attempt: number;
    file?: InstructionFile;
    error?: string;
  }>();
  const [saving, setSaving] = useState(false);
  const current =
    result?.service === service && result?.directory === directory && result?.attempt === attempt
      ? result
      : undefined;
  const file = current?.file;

  useEffect(() => {
    if (!service) return;
    let active = true;
    const request = { service, directory, attempt };
    void Promise.resolve()
      .then(() => service.readInstructionFile(ruleScope(directory)))
      .then(
        (file) => {
          if (active) setResult({ ...request, file });
        },
        (cause: unknown) => {
          if (active) setResult({ ...request, error: String(cause) });
        },
      );
    return () => {
      active = false;
    };
  }, [service, directory, attempt]);

  async function save(content: string) {
    if (!file || !service || saving) return false;
    setSaving(true);
    const request = { service, directory, attempt };
    try {
      const saved = await service.saveInstructionFile({
        scope: ruleScope(directory),
        expectedPath: file.path,
        expectedRevision: file.revision,
        content,
      });
      setResult({ ...request, file: saved });
      return true;
    } catch (cause) {
      setResult({ ...request, file, error: String(cause) });
      return false;
    } finally {
      setSaving(false);
    }
  }

  return {
    file,
    error: current?.error,
    loading: Boolean(service && !current),
    saving,
    save,
    reload: () => setAttempt((value) => value + 1),
  };
}

function ruleScope(directory?: string): InstructionFileScope {
  return directory ? { kind: "project", workingDirectory: directory } : { kind: "personal" };
}
