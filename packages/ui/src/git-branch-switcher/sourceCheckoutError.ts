export interface SourceCheckoutChangedInfo {
  expected: string;
  current: string;
  /** 仅当原检出为命名分支时可直接通过 git switch 切回；detached HEAD 或无仓库时不可直接切回。 */
  canSwitchBack: boolean;
}

const SOURCE_CHECKOUT_CHANGED_PATTERN =
  /Git checkout changed from (.+?) to (.+?)\. This session uses (.+?)\./u;

export function parseSourceCheckoutChangedError(
  message: string | null | undefined,
): SourceCheckoutChangedInfo | null {
  if (!message) return null;
  const match = SOURCE_CHECKOUT_CHANGED_PATTERN.exec(message);
  if (!match) return null;
  const expected = match[1]?.trim() ?? "";
  const current = match[2]?.trim() ?? "";
  const used = match[3]?.trim() ?? "";
  if (!expected || !current || expected !== used) return null;
  const canSwitchBack = expected !== "no Git checkout" && !expected.startsWith("detached HEAD ");
  return { expected, current, canSwitchBack };
}
