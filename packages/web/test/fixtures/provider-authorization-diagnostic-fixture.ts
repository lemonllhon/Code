import type { ProviderAuthorization } from "@lcode/shared";

/** 仅构造测试 Host 的公开视图；attempt Map 仍由原 fixture service 独占。 */
export function createFixtureAttempt(
  number: number,
  input: Pick<ProviderAuthorization, "channelId" | "methodId">,
  fixture: {
    authorizationMethod: ProviderAuthorization["method"];
    authorizationDiagnostic: ProviderAuthorization["diagnostic"];
    authorizationInstructions: string | null;
  },
): ProviderAuthorization {
  return {
    ...input,
    attemptId: `attempt-${number}`,
    status: "pending",
    method: fixture.authorizationMethod,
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
