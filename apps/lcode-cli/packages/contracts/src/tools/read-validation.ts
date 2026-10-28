import { z } from "zod";
import { getReadPdfPagesValidationFailure } from "./read-pdf.js";

const UNSUPPORTED_BINARY_EXTENSIONS = new Set([
  ".7z",
  ".a",
  ".bin",
  ".bz2",
  ".class",
  ".dll",
  ".dmg",
  ".dylib",
  ".exe",
  ".gz",
  ".jar",
  ".o",
  ".pyc",
  ".rar",
  ".so",
  ".tar",
  ".tgz",
  ".wasm",
  ".zip",
]);
const BLOCKING_DEVICE_PATHS = new Set([
  "/dev/console",
  "/dev/fd/0",
  "/dev/fd/1",
  "/dev/fd/2",
  "/dev/full",
  "/dev/random",
  "/dev/stderr",
  "/dev/stdin",
  "/dev/stdout",
  "/dev/tty",
  "/dev/urandom",
  "/dev/zero",
]);

export function validateReadInputSemantics(
  input: {
    file_path?: unknown;
    pages?: unknown;
    read_mode?: string;
    focus_line?: number;
    offset?: number;
    limit?: number;
  },
  context: z.RefinementCtx,
): void {
  if (typeof input.file_path !== "string") return;
  const filePath = input.file_path;
  const lowerPath = filePath.toLowerCase();
  const hasRange = input.offset !== undefined || input.limit !== undefined;
  if (
    (hasRange && (input.read_mode !== undefined || input.focus_line !== undefined)) ||
    (input.read_mode === "full" && input.focus_line !== undefined)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["read_mode"],
      message:
        "Use an explicit offset/limit, auto with optional focus_line, or full, without mixing them.",
    });
  }
  if (
    (input.read_mode !== undefined || input.focus_line !== undefined) &&
    /\.(?:pdf|png|jpe?g|gif|webp|mp4|mov|webm|mkv|avi|m4v)$/i.test(lowerPath)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["read_mode"],
      message: "read_mode and focus_line apply only to text files.",
    });
  }

  const pagesFailure =
    typeof input.pages === "string"
      ? getReadPdfPagesValidationFailure(filePath, input.pages)
      : undefined;
  if (pagesFailure) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["pages"],
      message: pagesFailure.message,
    });
    return;
  }

  validateReadPathSemantics(filePath, lowerPath, context);
}

function validateReadPathSemantics(
  filePath: string,
  lowerPath: string,
  context: z.RefinementCtx,
): void {
  if (BLOCKING_DEVICE_PATHS.has(lowerPath)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["file_path"],
      message: `Cannot read '${filePath}': this device file would block or produce infinite output.`,
    });
    return;
  }

  const extension = readFileExtension(lowerPath);
  if (!extension || !UNSUPPORTED_BINARY_EXTENSIONS.has(extension)) return;

  context.addIssue({
    code: z.ZodIssueCode.custom,
    path: ["file_path"],
    message: `This tool cannot read binary files. The file appears to be a binary ${extension} file. Please use appropriate tools for binary file analysis.`,
  });
}

function readFileExtension(path: string): string | undefined {
  const lastSlash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const basename = path.slice(lastSlash + 1);
  const dotIndex = basename.lastIndexOf(".");
  if (dotIndex <= 0) return undefined;
  return basename.slice(dotIndex);
}
