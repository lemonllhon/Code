import { replacePinned } from "./vendor-source-patch.mjs";

// 保留 agy 在推理路径上的原始说明，只读路径仅投影厂商明确给出的账号状态。
export function patchAgyReads(path, source) {
  if (path === "agy-cli/usage.mjs") {
    // 根因：agy -p /usage 报告正文可能仅写 "Eligibility check failed"，而 Google 验证提示/链接在原始 stderr/stdout；
    // 原 commandFailure 只检查报告正文且排在 ELIGIBILITY/NETWORK 后，导致把验证需求误判为“无资格”并回退直读（plugins 3694ffacb / #2422）。
    // 修复依据：同时对报告正文与原始 stderr/stdout 优先判定 agyReadIssue（验证/停用）与 LICENSE_REFUSAL，并透传 rawOutput。
    source = replacePinned(
      source,
      "function commandFailure(output) {",
      `export function agyReadIssue(refusal) {
  if (refusal === ACCOUNT_DISABLED_REFUSED) return "agy_account_disabled"
  if (refusal.startsWith("Google wants this account verified before Antigravity serves it again")) return "agy_verification_required"
  return ""
}
function commandFailure(output, raw = "") {
  const issue = agyReadIssue(agyRefusal(output)) || (raw ? agyReadIssue(agyRefusal(raw)) : "")
  if (issue) return new UsageError(issue, {kind: "account"})
  if (raw && LICENSE_REFUSAL.test(withoutDiagnostics(raw))) return new UsageError(LICENSE_REFUSED)`,
    );
    source = replacePinned(
      source,
      "    const failure = commandFailure(said)",
      '    const rawOutput = result.stderr + "\\n" + result.stdout\n    const failure = commandFailure(said, rawOutput)\n    failure.output ||= rawOutput\n    if (failure.kind === "account") throw failure',
    );
    return replacePinned(
      source,
      '      if (error?.kind === "cancel")',
      '      if (error?.kind === "account") return {windows: [], error: message, signIn: "kept"}\n      if (error?.kind === "cancel")',
    );
  }
  if (path !== "agy-cli/index.mjs") return source;
  source = replacePinned(
    source,
    "import { ACCOUNT_DISABLED_REFUSED, agyRefusal,",
    "import { ACCOUNT_DISABLED_REFUSED, agyReadIssue, agyRefusal,",
  );
  source = replacePinned(
    source,
    "const catalog = await loadModelCatalog(agy, { probeOffered: true })",
    `await loadModelCatalog(agy, { probeOffered: true })
        // Host 等当前账号的既有查询结束；其他账号、推理启动和取消仍由原 owner 管理。
        const state = ms()
        await state.modelCatalogRefreshPromise
        await state.offeredProbePromise
        const catalog = catalogOf(state.cachedModelCatalog)`,
  );
  return replacePinned(
    source,
    "        if (refused) throw new Error(refused)",
    '        if (refused) throw new Error(agyReadIssue(refused) || "Antigravity model catalog unavailable")',
  );
}
