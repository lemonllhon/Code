import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Emitter } from "@lcode/rpc";
import type { IFileService } from "@lcode/services";
import type { PromptLibrary, PromptLibraryChange } from "@lcode/shared";

const localSaves = new Emitter<{ service: IFileService; library: PromptLibrary }>();

export function usePromptLibrary(service: IFileService, enabled = true) {
  const [request, invalidate] = useReducer((value: number) => value + 1, 0);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    generation.current++;
    invalidate();
  }, []);
  const [read, setRead] = useState<{
    service: IFileService;
    library?: PromptLibrary;
    error?: string;
  }>();
  const view = enabled && read?.service === service ? read : undefined;
  useEffect(() => {
    if (!enabled) return;
    const subscription = service.onDidChangePromptLibrary?.(refresh);
    const localSubscription = localSaves.event(({ service: writer, library }) => {
      if (writer !== service) return;
      setRead((previous) =>
        previous?.service === service && (previous.library?.revision ?? -1) > library.revision
          ? previous
          : { service, library },
      );
      refresh();
    });
    window.addEventListener("focus", refresh);
    return () => {
      subscription?.dispose();
      localSubscription.dispose();
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, refresh, service]);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const requestedGeneration = generation.current;
    // 保存通知可在 React 清理旧 effect 前到达。丢弃这时返回的旧目录，避免标志回跳。
    const canPublish = () => current && requestedGeneration === generation.current;
    void Promise.resolve()
      .then(() => service.readPromptLibrary())
      .then(
        (library) => {
          if (canPublish()) setRead({ service, library });
        },
        (error: unknown) => {
          if (canPublish()) setRead({ service, error: String(error) });
        },
      );
    return () => {
      current = false;
    };
  }, [enabled, request, service]);

  const change = useCallback(
    async (expectedRevision: number, update: PromptLibraryChange) => {
      const library = await service.changePromptLibrary({ expectedRevision, change: update });
      localSaves.fire({ service, library });
      return library;
    },
    [service],
  );
  return { library: view?.library, error: view?.error, refresh, change };
}
