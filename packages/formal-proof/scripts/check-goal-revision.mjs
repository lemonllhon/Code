import { spawn } from "node:child_process";
import { once } from "node:events";
import { checkGoalRevision } from "../src/goal-revision.ts";
import { inspectSources } from "./goal-sources.mjs";

const guarded = checkGoalRevision("guarded");
const mutation = checkGoalRevision("withoutRevision");
const sources = await inspectSources();
const events = mutation.counterexample?.map((step) => step.event);
const current = sources.every((source) => source.current);
const valid = guarded.exhausted && guarded.accepted > 0 && guarded.rejectedStale > 0 && !!events;
const test = "apps/lcode-cli/packages/bootstrap/src/app/goal-revision-replay.integration.test.ts";
const args = ["--import", "tsx", test, "--events=" + events?.join(",")];
const report = {
  property: "Strict completion requires the active revision captured by verification",
  guarded,
  mutation: { mode: "withoutRevision", ...mutation },
  sources,
  replay: events ? "pnpm --dir packages/formal-proof replay:goal" : null,
};
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
if (!current || !valid) {
  if (!current) process.stderr.write("Review changed source ranges before refreshing the model.\n");
  if (!valid) process.stderr.write("Recheck the guarded model and mutation coverage.\n");
  process.exitCode = 1;
}
// 来源变化时仍运行已知反例，帮助区分实现缺陷与模型漂移；运行成功不能清除待复查状态。
if (events && process.argv.includes("--replay")) {
  const child = spawn(process.execPath, args, {
    cwd: new URL("../../../", import.meta.url),
    stdio: "inherit",
    windowsHide: true,
  });
  const [code] = await once(child, "close");
  if (code !== 0) process.exitCode = code ?? 1;
}
