import { useState, type RefObject } from "react";
import type { LCodeImportSessionSourceProvider } from "@lcode/shared";

export function useSessionMigrationSource(params: {
  operation: RefObject<boolean>;
  resetCandidates: () => void;
}) {
  const [provider, setProviderState] = useState<LCodeImportSessionSourceProvider>("claude");
  const [includeArchived, setIncludeArchivedState] = useState(false);
  const setProvider = (value: LCodeImportSessionSourceProvider) => {
    if (params.operation.current) return;
    params.resetCandidates();
    setIncludeArchivedState(false);
    setProviderState(value);
  };
  const setIncludeArchived = (value: boolean) => {
    if (params.operation.current) return;
    params.resetCandidates();
    setIncludeArchivedState(value);
  };
  return { provider, setProvider, includeArchived, setIncludeArchived };
}
