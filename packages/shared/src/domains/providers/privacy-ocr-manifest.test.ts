import assert from "node:assert/strict";
import test from "node:test";
import {
  PPOCR_MIRROR_BASE_URL,
  PPOCR_MODEL_FILES,
  PPOCR_MODEL_LICENSE,
  PPOCR_MODEL_NAME,
  PPOCR_PIN_DIR_NAME,
  PPOCR_PRIMARY_BASE_URL,
  PPOCR_TOTAL_BYTES,
  buildOcrDownloadCandidateUrls,
  buildOcrModelFileUrl,
  normalizeOcrMirrorBaseUrl,
} from "./privacy-ocr-manifest.js";

test("PP-OCRv6 manifest pins exact Apache-2.0 files, sizes, and sha256 digests", () => {
  assert.equal(PPOCR_MODEL_NAME, "PP-OCRv6");
  assert.equal(PPOCR_MODEL_LICENSE, "Apache-2.0");
  assert.equal(PPOCR_PIN_DIR_NAME, "28fe58b8f84f");
  assert.equal(PPOCR_MODEL_FILES.length, 3);
  assert.equal(PPOCR_TOTAL_BYTES, 31_190_469);
  for (const file of PPOCR_MODEL_FILES) {
    assert.match(file.revision, /^[a-f0-9]{40}$/u);
    assert.match(file.sha256, /^[a-f0-9]{64}$/u);
    assert.ok(file.size > 0);
  }
});

test("normalizeOcrMirrorBaseUrl allows https and loopback http, rejects insecure or credentialed URLs", () => {
  assert.equal(normalizeOcrMirrorBaseUrl(undefined), undefined);
  assert.equal(normalizeOcrMirrorBaseUrl("   "), undefined);
  assert.equal(normalizeOcrMirrorBaseUrl("https://hf-mirror.com///"), "https://hf-mirror.com");
  assert.equal(
    normalizeOcrMirrorBaseUrl("https://mirror.example.test/hf/"),
    "https://mirror.example.test/hf",
  );
  assert.equal(normalizeOcrMirrorBaseUrl("http://127.0.0.1:9000/"), "http://127.0.0.1:9000");
  assert.equal(normalizeOcrMirrorBaseUrl("http://localhost:9000"), "http://localhost:9000");
  assert.equal(normalizeOcrMirrorBaseUrl("http://[::1]:9000/"), "http://[::1]:9000");

  assert.equal(normalizeOcrMirrorBaseUrl("http://hf-mirror.com"), undefined);
  assert.equal(normalizeOcrMirrorBaseUrl("https://user:pass@hf-mirror.com"), undefined);
  assert.equal(normalizeOcrMirrorBaseUrl("file:///tmp/model"), undefined);
  assert.equal(normalizeOcrMirrorBaseUrl("not a url"), undefined);
});

test("buildOcrDownloadCandidateUrls puts custom mirror first, deduplicates built-ins, and preserves revision paths", () => {
  const det = PPOCR_MODEL_FILES[0]!;
  assert.equal(
    buildOcrModelFileUrl(det, PPOCR_PRIMARY_BASE_URL),
    `${PPOCR_PRIMARY_BASE_URL}/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx`,
  );

  assert.deepEqual(buildOcrDownloadCandidateUrls(det), [
    buildOcrModelFileUrl(det, PPOCR_PRIMARY_BASE_URL),
    buildOcrModelFileUrl(det, PPOCR_MIRROR_BASE_URL),
  ]);

  assert.deepEqual(buildOcrDownloadCandidateUrls(det, "https://hf-mirror.com/"), [
    buildOcrModelFileUrl(det, PPOCR_MIRROR_BASE_URL),
    buildOcrModelFileUrl(det, PPOCR_PRIMARY_BASE_URL),
  ]);

  assert.deepEqual(buildOcrDownloadCandidateUrls(det, "https://mirror.corp.test/hf/"), [
    buildOcrModelFileUrl(det, "https://mirror.corp.test/hf"),
    buildOcrModelFileUrl(det, PPOCR_PRIMARY_BASE_URL),
    buildOcrModelFileUrl(det, PPOCR_MIRROR_BASE_URL),
  ]);
});
