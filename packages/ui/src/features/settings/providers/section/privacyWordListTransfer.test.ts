import assert from "node:assert/strict";
import test from "node:test";
import {
  formatPrivacyWordListExport,
  MAX_PRIVACY_WORD_LIST_FILE_BYTES,
  mergePrivacyWordListText,
  readPrivacyWordListFile,
} from "./privacyWordListTransfer.js";

test("U03 word list merge preserves existing entries, strips BOM, deduplicates, and caps at limit", () => {
  const merged = mergePrivacyWordListText(
    "ProjectAlpha\nInternalCode",
    "\uFEFFInternalCode\n\nSecretClient \r\n",
  );
  assert.deepEqual(merged, {
    text: "ProjectAlpha\nInternalCode\nSecretClient",
    added: 1,
    total: 3,
    truncated: false,
  });

  const capped = mergePrivacyWordListText("a\nb", "c\nd\ne", 3);
  assert.deepEqual(capped, {
    text: "a\nb\nc",
    added: 1,
    total: 3,
    truncated: true,
  });
});

test("U03 word list export normalizes unique lines and file reader enforces 4 MB limit", async () => {
  assert.equal(formatPrivacyWordListExport("  foo \n\nbar\nfoo\n"), "foo\nbar\n");
  assert.equal(formatPrivacyWordListExport("   \n\n"), "");

  assert.equal(
    await readPrivacyWordListFile({ size: 12, text: async () => "alpha\nbeta\n" }),
    "alpha\nbeta\n",
  );
  await assert.rejects(
    readPrivacyWordListFile({
      size: MAX_PRIVACY_WORD_LIST_FILE_BYTES + 1,
      text: async () => "never",
    }),
    /PRIVACY_WORD_LIST_TOO_LARGE/u,
  );
});
