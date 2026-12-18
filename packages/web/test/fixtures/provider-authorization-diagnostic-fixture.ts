import type { ProviderAccount, ProviderAuthorization } from "@lcode/shared";

/** 仅构造测试 Host 的公开视图；attempt Map 仍由原 fixture service 独占。 */
export function createFixtureAttempt(
  number: number,
  input: Pick<ProviderAuthorization, "channelId" | "methodId">,
  fixture: {
    authorizationMethod: ProviderAuthorization["method"];
    authorizationDiagnostic: ProviderAuthorization["diagnostic"];
    authorizationInstructions: string | null;
    authorizationCanPasteCallback?: boolean;
    authorizationSuppressAutoOpen?: boolean;
  },
): ProviderAuthorization {
  return {
    ...input,
    attemptId: `attempt-${number}`,
    status: "pending",
    method: fixture.authorizationMethod,
    ...(fixture.authorizationCanPasteCallback ? { canPasteCallback: true } : {}),
    ...(fixture.authorizationSuppressAutoOpen ? { suppressAutoOpen: true } : {}),
    diagnostic: fixture.authorizationDiagnostic,
    url: "https://example.test/authorize",
    instructions: fixture.authorizationInstructions ?? "Fixture browser authorization",
  };
}
/** 无额外时钟：测试显式发布 Host 已结束的后续工作事实。 */
export function projectFixtureAuthorizationDiagnostic(
  attempt: ProviderAuthorization,
  diagnostic: ProviderAuthorization["diagnostic"],
): ProviderAuthorization {
  return attempt.status === "completed" &&
    attempt.diagnostic?.followupPending &&
    diagnostic?.followupPending === false
    ? { ...attempt, diagnostic }
    : attempt;
}

export function importFixtureAuthorizationFiles(
  channelId: string,
  rawFiles: string | undefined,
  accounts: ProviderAccount[],
  nextAccountId: () => string,
): NonNullable<ProviderAuthorization["results"]> {
  const files = JSON.parse(rawFiles ?? "[]") as Array<{ name: string; content: string }>;
  const results: NonNullable<ProviderAuthorization["results"]>[number][] = [];
  for (const [index, file] of files.entries()) {
    let name: string;
    try {
      name = (JSON.parse(file.content) as { name: string }).name;
      if (!name) throw new Error("invalid");
    } catch {
      results.push({ index, label: file.name, status: "failed", error: "invalid_credentials" });
      continue;
    }
    const existing = accounts.find((account) => account.displayName === name);
    if (existing) {
      results.push({
        index,
        label: name,
        status: "exists",
        connectionId: existing.connectionId,
      });
      continue;
    }
    const connectionId = nextAccountId();
    accounts.push({
      connectionId,
      channelId,
      displayName: name,
      enabled: true,
      status: "ready",
      models: [],
    });
    results.push({ index, label: name, status: "added", connectionId });
  }
  return results;
}
