import { useState } from "react";
import type { IGitBackupService } from "@lcode/services";
import type { IPlatformService } from "@lcode/shared";
import { exportGitBackupPrivateKey } from "./useGitBackupActions.js";

export function useGitBackupKeys({
  service,
  platform,
  execute,
  notify,
}: {
  service: IGitBackupService | null;
  platform: IPlatformService | null;
  execute: (
    kind: "publicKey" | "export",
    action: (isCurrent: () => boolean) => Promise<void>,
  ) => Promise<void>;
  notify: (notice: { id: string }) => void;
}) {
  const [publicKey, setPublicKey] = useState<string | null>(null);
  return {
    publicKey,
    closePublicKey: () => setPublicKey(null),
    viewPublicKey: () =>
      execute("publicKey", async (isCurrent) => {
        const key = await service!.getPublicKey();
        if (isCurrent()) setPublicKey(key);
      }),
    exportPrivateKey: () =>
      execute("export", async (isCurrent) => {
        const result = await exportGitBackupPrivateKey(service!, platform, isCurrent);
        if (isCurrent() && result !== "stale")
          notify({
            id:
              result === "canceled"
                ? "settings.gitBackup.exportCanceled"
                : platform?.canSelectFilePath
                  ? "settings.gitBackup.exported"
                  : "settings.gitBackup.downloadStarted",
          });
      }),
  };
}
