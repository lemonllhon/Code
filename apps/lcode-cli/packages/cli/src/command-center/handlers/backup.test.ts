import assert from "node:assert/strict";
import test from "node:test";
import { handleBackupCommand } from "./backup.js";
import type { CommandCenterDeps } from "../types.js";

test("legacy backup commands navigate to the owning Host without inventing state", async () => {
  for (const subcommand of ["", "enable", "disable", "status", "run", "configure"]) {
    const result = await handleBackupCommand(subcommand, {
      getLocale: () => "en-US",
    } as CommandCenterDeps);
    assert.match(result.response ?? "", /Settings → Data & Statistics → Automatic Backup/);
    assert.doesNotMatch(
      result.response ?? "",
      /triggered|Enabled:|enabled\.|disabled\.|accessKeySecret|git-backup-config\.json/i,
    );
  }
});
