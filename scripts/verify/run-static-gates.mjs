import { resolve } from "node:path";
import { verifyClientUiI18n, clientUiI18nGate } from "./verify-client-ui-i18n.mjs";
import { verifyCssSelectors, cssSelectorsGate } from "./verify-css-selectors.mjs";
import { verifyEmptyCatch, emptyCatchGate } from "./verify-empty-catch.mjs";
import { verifyNoUnknownCasts, noUnknownCastsGate } from "./verify-no-unknown-casts.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const prune = args.length === 1 && args[0] === "--prune";

if (args.length > 0 && !prune) {
  console.error("Usage: node scripts/verify/run-static-gates.mjs [--prune]");
  process.exit(1);
}

const gates = [
  [emptyCatchGate, verifyEmptyCatch],
  [noUnknownCastsGate, verifyNoUnknownCasts],
  [clientUiI18nGate, verifyClientUiI18n],
  [cssSelectorsGate, verifyCssSelectors],
];

let failed = false;
for (const [gate, runner] of gates) {
  try {
    const count = runner(repoRoot, { prune });
    console.log(gate.success(count));
  } catch (error) {
    failed = true;
    console.error(error instanceof Error ? error.message : String(error));
  }
}

if (failed) {
  process.exitCode = 1;
}
