import assert from "node:assert/strict";
import test from "node:test";
import { findUiI18nFindingsInSource } from "./verify-client-ui-i18n.mjs";
import { findCostlyCssSelectorsInSource } from "./verify-css-selectors.mjs";
import { findEmptyCatchesInSource } from "./verify-empty-catch.mjs";
import { findTypeAndBrowserSafetyFindings } from "./verify-no-unknown-casts.mjs";

test("verify-empty-catch rejects unnamed, unexplained, or multi-statement-try empty catches and accepts single-statement explained ones", () => {
  const bad = findEmptyCatchesInSource(
    "packages/services/src/demo.ts",
    `
    try {
      stepOne();
      stepTwo();
    } catch {}
    `,
  );
  assert.equal(bad.length, 1);
  assert.deepEqual(bad[0]?.defects, ["unnamed", "unexplained", "wide-try"]);

  const goodSrcA = `
    try {
      cleanupSocket();
    } catch (_cleanupIgnored) {
      // Socket already closed during teardown; safe to ignore.
    }
  `;
  const goodSrcB = `
    try {
      // Changing comments or formatting must keep 0 defects
      cleanupSocket( );
    } catch (_cleanupIgnored) {
      // Updated explanation comment.
    }
  `;
  assert.equal(findEmptyCatchesInSource("packages/services/src/demo.ts", goodSrcA).length, 0);
  assert.equal(findEmptyCatchesInSource("packages/services/src/demo.ts", goodSrcB).length, 0);

  // Syntax fingerprint ignores comment changes on baselined legacy items
  const legacyA = findEmptyCatchesInSource(
    "packages/services/src/legacy.ts",
    `try { a(); b(); } catch (_err) { /* old comment */ }`,
  );
  const legacyB = findEmptyCatchesInSource(
    "packages/services/src/legacy.ts",
    `try {\n  a();\n  b();\n} catch (_err) {\n  // reformatted with new comment\n}`,
  );
  assert.equal(legacyA[0]?.fingerprint, legacyB[0]?.fingerprint);
});

test("verify-no-unknown-casts catches as unknown and unguarded UI crypto.randomUUID while allowing optional-chained fallback", () => {
  const findings = findTypeAndBrowserSafetyFindings(
    "packages/ui/src/features/demo.ts",
    `
    const x = value as unknown as string;
    const badId = crypto.randomUUID();
    const safeId = globalThis.crypto?.randomUUID?.() ?? "fallback";
    `,
  );
  assert.deepEqual(
    findings.map((f) => f.kind),
    ["unknown-cast", "unguarded-random-uuid"],
  );
});

test("verify-client-ui-i18n catches hardcoded Chinese and English UI phrases while allowing i18n keys and technical tokens", () => {
  const findings = findUiI18nFindingsInSource(
    "packages/ui/src/features/DemoPanel.tsx",
    `
    export function DemoPanel({ t }: { t: (k: string) => string }) {
      return (
        <div aria-label="Save workspace changes" data-testid="demo.panel">
          <span>{t("settings.general.title")}</span>
          <span>UTF-8</span>
          <button placeholder="请输入工作区名称">Confirm Action</button>
        </div>
      );
    }
    `,
  );
  assert.equal(findings.length, 3);
});

test("verify-css-selectors catches :has() outside subject and unkeyed :not()/:has()/:empty subjects while allowing keyed subjects", () => {
  const findings = findCostlyCssSelectorsInSource(
    "packages/ui/src/features/chat.css",
    `
    .row:has(.active) .badge { color: red; }
    .row > :not(.nav) { opacity: 0.5; }
    .row > .item:not(.nav) { opacity: 1; }
    .card:has(.icon) { display: flex; }
    /* css-selector-gate: bounded 4-item toolbar container */
    .toolbar:has(.open) .chevron { transform: rotate(90deg); }
    @keyframes pulse {
      0% { opacity: 0.4; }
      100% { opacity: 1; }
    }
    `,
  );
  assert.deepEqual(
    findings.map((f) => f.defect),
    ["has-outside-subject", "unkeyed-costly-subject"],
  );
});
