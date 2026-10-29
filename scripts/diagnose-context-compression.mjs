import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectContextArtifact } from "./context-compression-artifact-report.mjs";
import { createContextLogReport, scanContextLog } from "./context-compression-log-report.mjs";

export function parseContextDiagnosticArgs(args) {
  const options = { logs: [] };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (
      !["--bundle", "--log", "--session"].includes(key) ||
      !args[i + 1] ||
      args[i + 1].startsWith("--")
    ) {
      throw new Error("invalid_arguments");
    }
    const value = args[++i];
    if (key === "--log") options.logs.push(value);
    else {
      const name = key === "--bundle" ? "bundle" : "sessionId";
      if (options[name]) throw new Error("duplicate_argument");
      options[name] = value;
    }
  }
  if (
    (!options.bundle && !options.logs.length) ||
    options.logs.length > 16 ||
    (options.sessionId && (!options.logs.length || options.sessionId.length > 128))
  ) {
    throw new Error("invalid_arguments");
  }
  return options;
}

export async function diagnoseContextCompression(
  options,
  root = resolve(import.meta.dirname, ".."),
) {
  const artifact = options.bundle ? await inspectContextArtifact(root, options.bundle) : undefined;
  let logs;
  if (options.logs.length) {
    const report = createContextLogReport({ sessionId: options.sessionId });
    for (const path of new Set(options.logs.map((entry) => resolve(entry))))
      await scanContextLog(path, report);
    logs = report.finish();
  }
  return { kind: "context_compression_acceptance_evidence", version: 1, artifact, logs };
}

export function contextDiagnosticExitCode(report) {
  if (report.artifact && report.artifact.status !== "matched") return 1;
  if (report.logs && report.logs.status !== "observed") return 2;
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await diagnoseContextCompression(
      parseContextDiagnosticArgs(process.argv.slice(2)),
    );
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = contextDiagnosticExitCode(report);
  } catch {
    process.stderr.write(
      "Context diagnosis failed. Usage: node scripts/diagnose-context-compression.mjs [--bundle FILE] [--log FILE ...] [--session ID]\n",
    );
    process.exitCode = 2;
  }
}
