import { homedir } from "node:os";
import { join } from "node:path";
import { cleanupDiagnosticFiles, type DiagnosticCleanupResult } from "@lcode/shared/node";

// 系统 DiagnosticReports 是共享目录：只认产品及其命名 Helper，不把 Electron/node 当成归属依据。
const LCODE_CRASH_REPORT =
  /^LCode(?: Preview)?(?: Helper(?: \((?:Renderer|GPU|Plugin)\))?)?[-_]\d{4}-\d{2}-\d{2}[^/\\]*\.(?:ips|crash|hang)$/i;

export async function cleanupDesktopDiagnostics(options: {
  appConfigDir: string;
  logDir?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  now?: Date;
}): Promise<DiagnosticCleanupResult> {
  const home = options.homeDir ?? homedir();
  const cli = join(home, ".lcode", "cli");
  const sources: Array<{
    directory: string;
    recursive?: boolean;
    matches?: (name: string) => boolean;
  }> = [
    { directory: options.logDir ?? join(options.appConfigDir, "logs") },
    { directory: join(options.appConfigDir, "crash", "archive") },
    { directory: join(options.appConfigDir, "dev", "stdio-traffic"), recursive: true },
    { directory: join(options.appConfigDir, "acp-traffic-proxy"), recursive: true },
    { directory: join(options.appConfigDir, "acp-stream-diagnostics"), recursive: true },
    { directory: join(options.appConfigDir, "perf"), recursive: true },
    { directory: join(cli, "log") },
    { directory: join(cli, "debug"), matches: isModelIOFile },
    { directory: join(cli, "rollout"), matches: isModelIOFile },
    { directory: join(home, ".lcode", "logs"), recursive: true },
    {
      directory: join(home, ".lcode", "computer-use", "run"),
      matches: (name) => name.endsWith(".exit.log"),
    },
  ];
  if ((options.platform ?? process.platform) === "darwin") {
    const reports = join(home, "Library", "Logs", "DiagnosticReports");
    for (const directory of [reports, join(reports, "Retired")]) {
      sources.push({ directory, matches: (name) => LCODE_CRASH_REPORT.test(name) });
    }
  }
  const result: DiagnosticCleanupResult = { deletedFiles: [], failedFiles: [], scannedFiles: 0 };
  for (const source of sources) {
    const cleaned = await cleanupDiagnosticFiles({ ...source, now: options.now });
    result.deletedFiles.push(...cleaned.deletedFiles);
    result.failedFiles.push(...cleaned.failedFiles);
    result.scannedFiles += cleaned.scannedFiles;
  }
  return result;
}

function isModelIOFile(name: string): boolean {
  return /^model-io-[\w-]+\.jsonl$/.test(name);
}
