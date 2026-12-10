import { useEffect, useState } from "react";
import type { EditorInfo } from "@lcode/shared";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { sortInstalledEditorsForOpenWith } from "@/features/file-explorer/model/openWithEditors.js";
import { logger } from "@/shared/lib/logger.js";

export function useInstalledFileTreeEditors() {
  const platform = usePlatform();
  const [installedEditors, setInstalledEditors] = useState<EditorInfo[]>([]);

  useEffect(() => {
    let disposed = false;

    platform
      .getInstalledEditors()
      .then((editors) => {
        if (!disposed) {
          setInstalledEditors(sortInstalledEditorsForOpenWith(editors));
        }
      })
      .catch((error) => {
        logger.warn("[WorkspaceFileTree] 获取已安装 IDE 列表失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return () => {
      disposed = true;
    };
  }, [platform]);

  return { installedEditors };
}
