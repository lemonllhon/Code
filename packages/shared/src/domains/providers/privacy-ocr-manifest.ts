export interface PrivacyOcrModelFileSpec {
  readonly id: "det" | "rec" | "dict";
  readonly repo: string;
  readonly revision: string;
  readonly remotePath: string;
  readonly fileName: string;
  readonly size: number;
  readonly sha256: string;
}

export const PPOCR_MODEL_NAME = "PP-OCRv6";
export const PPOCR_MODEL_LICENSE = "Apache-2.0";
export const PPOCR_PIN_DIR_NAME = "28fe58b8f84f";
export const PPOCR_PRIMARY_BASE_URL = "https://huggingface.co";
export const PPOCR_MIRROR_BASE_URL = "https://hf-mirror.com";

export const PPOCR_MODEL_FILES: readonly PrivacyOcrModelFileSpec[] = [
  {
    id: "det",
    repo: "PaddlePaddle/PP-OCRv6_small_det_onnx",
    revision: "28fe5895c24fd108c19eb3e8479f4ab385fbfc62",
    remotePath: "inference.onnx",
    fileName: "det.onnx",
    size: 9_880_512,
    sha256: "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e",
  },
  {
    id: "rec",
    repo: "PaddlePaddle/PP-OCRv6_small_rec_onnx",
    revision: "b8f84f0b80c529de40b4fbb3544b84fa7233a513",
    remotePath: "inference.onnx",
    fileName: "rec.onnx",
    size: 21_159_378,
    sha256: "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634",
  },
  {
    id: "dict",
    repo: "PaddlePaddle/PP-OCRv6_small_rec_onnx",
    revision: "b8f84f0b80c529de40b4fbb3544b84fa7233a513",
    remotePath: "inference.yml",
    fileName: "rec.yml",
    size: 150_579,
    sha256: "ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1",
  },
] as const;

export const PPOCR_TOTAL_BYTES = PPOCR_MODEL_FILES.reduce((sum, file) => sum + file.size, 0);

/** 校验并归一化可选的 OCR 镜像基础地址；仅接受无内嵌凭据的 https:// 或本地环回 http://。 */
export function normalizeOcrMirrorBaseUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.username || parsed.password) return undefined;
  const loopback =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    return undefined;
  }
  return parsed.toString().replace(/\/+$/u, "");
}

export function buildOcrModelFileUrl(
  file: PrivacyOcrModelFileSpec,
  baseUrl = PPOCR_PRIMARY_BASE_URL,
): string {
  const normalized = baseUrl.replace(/\/+$/u, "");
  return `${normalized}/${file.repo}/resolve/${file.revision}/${file.remotePath}`;
}

export function buildOcrDownloadCandidateUrls(
  file: PrivacyOcrModelFileSpec,
  customMirrorBaseUrl?: string,
): string[] {
  const bases: string[] = [];
  const custom = normalizeOcrMirrorBaseUrl(customMirrorBaseUrl);
  if (custom) bases.push(custom);
  for (const builtin of [PPOCR_PRIMARY_BASE_URL, PPOCR_MIRROR_BASE_URL]) {
    if (!bases.includes(builtin)) bases.push(builtin);
  }
  return bases.map((base) => buildOcrModelFileUrl(file, base));
}

export interface PrivacyOcrModelStatus {
  modelName: string;
  license: string;
  installed: boolean;
  totalBytes: number;
  downloadedBytes: number;
  downloading: boolean;
  installDir: string;
  systemEngineName?: string;
  error?: string;
}
