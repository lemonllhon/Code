import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";

export interface SourceCheckoutChangedInfo {
  expected: string;
  current: string;
  /** 仅当原检出为命名分支时可直接通过 git switch 切回；detached HEAD 或无仓库时不可直接切回。 */
  canSwitchBack: boolean;
}

type SourceCheckoutError =
  | { kind: "changed"; mismatch: SourceCheckoutChangedInfo }
  | { kind: "missing" | "unavailable" };

const SOURCE_CHECKOUT_CHANGED_PATTERN =
  /Git checkout changed from (.+?) to (.+?)\. This session uses (.+?)\.(?=\s|$)/u;

function parseSourceCheckoutMessage(
  message: string | null | undefined,
): SourceCheckoutError | null {
  if (!message) return null;
  const match = SOURCE_CHECKOUT_CHANGED_PATTERN.exec(message);
  if (!match) return null;
  const expected = match[1]?.trim() ?? "";
  const current = match[2]?.trim() ?? "";
  const used = match[3]?.trim() ?? "";
  if (!expected || !current || expected !== used || expected === current) return null;
  // 旧版探测失败也会报分支切换。缺少当前引用时，既不能切回，也不能采用未知的 HEAD。
  if (current === "no Git checkout") return { kind: "unavailable" };
  const canSwitchBack = expected !== "no Git checkout" && !expected.startsWith("detached HEAD ");
  return { kind: "changed", mismatch: { expected, current, canSwitchBack } };
}

export function parseSourceCheckoutChangedError(
  message: string | null | undefined,
): SourceCheckoutChangedInfo | null {
  const checkout = parseSourceCheckoutMessage(message);
  return checkout?.kind === "changed" ? checkout.mismatch : null;
}

export function resolveSourceCheckoutError(error: LCodeUiError): SourceCheckoutError | null {
  if (error.code === "SOURCE_CHECKOUT_MISSING") return { kind: "missing" };
  if (error.code === "SOURCE_CHECKOUT_UNAVAILABLE") return { kind: "unavailable" };
  return (
    parseSourceCheckoutMessage(error.message) ??
    parseSourceCheckoutMessage(error.underlyingErrorMessage) ??
    (error.code === "SOURCE_CHECKOUT_CHANGED" ? { kind: "unavailable" } : null)
  );
}

export function sourceCheckoutErrorDetail(error: LCodeUiError): string | undefined {
  // CLI 的 detail 可能按行拼接外层包装和根因，整段去重仍会重复显示同一条错误。
  const lines = [
    error.message,
    error.underlyingErrorMessage,
    error.detail,
    error.underlyingErrorDetail,
  ]
    .flatMap((text) => text?.split("\n") ?? [])
    .map((line) => line.trim())
    .filter((line) => line && line !== "Turn execution failed");
  return [...new Set(lines)].join("\n") || undefined;
}
