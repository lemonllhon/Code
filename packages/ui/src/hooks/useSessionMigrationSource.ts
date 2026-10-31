import { useEffect, useState, type RefObject } from "react";
import {
  SESSION_IMPORT_MAX_FILE_BYTES,
  type LCodeImportSessionSourceProvider,
} from "@lcode/shared";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function useSessionMigrationSource(params: {
  workspacePath: string | null;
  workspaceIdentity?: string;
  operation: RefObject<boolean>;
  revision: RefObject<number>;
  resetCandidates: () => void;
  setScanError: (message: string) => void;
}) {
  const [provider, setProviderState] = useState<LCodeImportSessionSourceProvider>("claude");
  const [exportFile, setExportFile] = useState<{ name: string; json: string } | null>(null);
  const [targetWorkspacePath, setTargetWorkspacePathState] = useState(params.workspacePath ?? "");
  const [isReadingFile, setIsReadingFile] = useState(false);
  const platform = useOptionalPlatform();
  const { intl } = useLCodeIntl();
  useEffect(() => {
    setExportFile(null);
    setTargetWorkspacePathState(params.workspacePath ?? "");
  }, [params.workspacePath, params.workspaceIdentity]);
  const setProvider = (value: LCodeImportSessionSourceProvider) => {
    if (params.operation.current) return;
    params.resetCandidates();
    setExportFile(null);
    setProviderState(value);
  };
  const setTargetWorkspacePath = (value: string) => {
    if (params.operation.current) return;
    params.resetCandidates();
    setTargetWorkspacePathState(value);
  };
  const loadExportFile = async (file: File | undefined) => {
    if (params.operation.current) return;
    params.resetCandidates();
    setExportFile(null);
    if (!file) return;
    const requestRevision = params.revision.current;
    setIsReadingFile(true);
    params.operation.current = true;
    try {
      if (file.size > SESSION_IMPORT_MAX_FILE_BYTES)
        throw new Error(intl.formatMessage({ id: "settings.migration.fileTooLarge" }));
      const json = await file.text();
      if (params.revision.current === requestRevision) setExportFile({ name: file.name, json });
    } catch (error) {
      if (params.revision.current === requestRevision)
        params.setScanError(error instanceof Error ? error.message : String(error));
    } finally {
      params.operation.current = false;
      setIsReadingFile(false);
    }
  };
  const chooseTargetWorkspace = async () => {
    const requestRevision = params.revision.current;
    const path = await platform?.selectDirectory();
    if (path && params.revision.current === requestRevision) setTargetWorkspacePath(path);
  };
  return {
    provider,
    setProvider,
    exportFile,
    targetWorkspacePath,
    setTargetWorkspacePath,
    isReadingFile,
    loadExportFile,
    chooseTargetWorkspace: params.workspaceIdentity ? undefined : chooseTargetWorkspace,
  };
}
