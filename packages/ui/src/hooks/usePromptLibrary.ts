import { useCallback, useEffect, useReducer, useState } from "react";
import type { IFileService } from "@lcode/services";
import type { PromptLibrary, PromptLibraryChange } from "@lcode/shared";

const LIBRARY_CHANGED = "lcode:prompt-library-changed";

export function usePromptLibrary(service: IFileService, enabled = true) {
  const [request, refresh] = useReducer((value: number) => value + 1, 0);
  const [read, setRead] = useState<{
    service: IFileService;
    library?: PromptLibrary;
    error?: string;
  }>();
  const view = enabled && read?.service === service ? read : undefined;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void Promise.resolve()
      .then(() => service.readPromptLibrary())
      .then(
        (library) => {
          if (current) setRead({ service, library });
        },
        (error: unknown) => {
          if (current) setRead({ service, error: String(error) });
        },
      );
    window.addEventListener(LIBRARY_CHANGED, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener(LIBRARY_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, request, service]);

  const change = useCallback(
    async (expectedRevision: number, update: PromptLibraryChange) => {
      const library = await service.changePromptLibrary({ expectedRevision, change: update });
      setRead({ service, library });
      window.dispatchEvent(new Event(LIBRARY_CHANGED));
      return library;
    },
    [service],
  );
  return { library: view?.library, error: view?.error, refresh, change };
}
