import { useEffect, useState } from "react";
import type { IFileService } from "@lcode/services";
import type { InstructionFile, InstructionFileScope } from "@lcode/shared";

export function usePromptRuleFile(service?: IFileService, directory?: string, memberRoot?: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    service: IFileService;
    directory?: string;
    memberRoot?: string;
    attempt: number;
    file?: InstructionFile;
    error?: string;
  }>();
  const [saving, setSaving] = useState(false);
  const current =
    result?.service === service &&
    result?.directory === directory &&
    result?.memberRoot === memberRoot &&
    result?.attempt === attempt
      ? result
      : undefined;
  const file = current?.file;

  useEffect(() => {
    if (!service) return;
    let active = true;
    const request = { service, directory, memberRoot, attempt };
    void Promise.resolve()
      .then(async () => {
        try {
          return await service.readInstructionFile(ruleScope(directory, memberRoot));
        } catch (error) {
          // 旧 Host 对未知字段采用严格校验；仅在成员根重试旧只读接口，绝不解除子目录边界。
          if (
            !memberRoot ||
            directory !== memberRoot ||
            !/unrecognized_keys|unrecognized key/iu.test(String(error))
          )
            throw error;
          return service.readInstructionFile(ruleScope(directory));
        }
      })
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
  }, [service, directory, memberRoot, attempt]);

  async function save(content: string, base = file, directoryTarget = false, operationId?: string) {
    if (!file || !base || !service || saving) return false;
    setSaving(true);
    const request = { service, directory, memberRoot, attempt };
    try {
      const saved = await service.saveInstructionFile({
        scope:
          directoryTarget && directory
            ? { kind: "project", workingDirectory: directory, memberRoot, target: "directory" }
            : ruleScope(directory, base.directoryTargetPath ? memberRoot : undefined),
        ...(operationId &&
          base.targetId && { operationId, targetId: base.targetId, baseContent: base.content }),
        expectedPath: base.path,
        expectedRevision: base.revision,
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
    async undo() {
      if (!service?.undoInstructionFile || !file?.lastOperationId || saving) return;
      setSaving(true);
      const request = { service, directory, memberRoot, attempt };
      try {
        await service.undoInstructionFile({
          scope: ruleScope(directory, memberRoot),
          expectedPath: file.path,
          operationId: file.lastOperationId,
        });
        setAttempt((v) => v + 1);
      } catch (e) {
        setResult({ ...request, file, error: String(e) });
      } finally {
        setSaving(false);
      }
    },
    reload: () => setAttempt((value) => value + 1),
  };
}

function ruleScope(directory?: string, memberRoot?: string): InstructionFileScope {
  return directory
    ? { kind: "project", workingDirectory: directory, ...(memberRoot ? { memberRoot } : {}) }
    : { kind: "personal" };
}
