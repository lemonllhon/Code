import assert from "node:assert/strict";
import test from "node:test";
import {
  FILE_VIEWER_MAX_TEXT_BYTES,
  FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES,
  formatPreviewByteSize,
  shouldEnablePreviewSyntaxHighlighting,
} from "./textPreviewPolicy.js";

test("text preview limit is 2 MB and syntax highlighting degrades for truncated or >512 KB slices", () => {
  assert.equal(FILE_VIEWER_MAX_TEXT_BYTES, 2 * 1024 * 1024);
  assert.equal(FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES, 512 * 1024);

  assert.equal(shouldEnablePreviewSyntaxHighlighting({ bytesRead: 1024, truncated: false }), true);
  assert.equal(
    shouldEnablePreviewSyntaxHighlighting({
      bytesRead: FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES,
      truncated: false,
    }),
    true,
  );
  assert.equal(
    shouldEnablePreviewSyntaxHighlighting({
      bytesRead: FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES + 1,
      truncated: false,
    }),
    false,
  );
  assert.equal(
    shouldEnablePreviewSyntaxHighlighting({ bytesRead: 64 * 1024, truncated: true }),
    false,
  );
});

test("formatPreviewByteSize formats bytes, KB, and MB cleanly", () => {
  assert.equal(formatPreviewByteSize(0, "en-US"), "0 B");
  assert.equal(formatPreviewByteSize(512, "en-US"), "512 B");
  assert.equal(formatPreviewByteSize(256 * 1024, "en-US"), "256 KB");
  assert.equal(formatPreviewByteSize(2 * 1024 * 1024, "en-US"), "2 MB");
  assert.equal(formatPreviewByteSize(3.5 * 1024 * 1024, "zh-CN"), "3.5 MB");
});
