import { replacePinned } from "./vendor-source-patch.mjs";

/** 上游默认策略与 LCode 的单次准入不同；只在已校验的构建副本保留本地契约。 */
export function patchNovemberProvider(path, source) {
  if (path === "commandcode/index.mjs") {
    // 400 可教会下一次已准入请求需要 reasoning，但同一许可不能隐藏第二次 POST。
    return replacePinned(
      source,
      "if (again !== undefined && again !== body)",
      "if (!init.routingSingleAttempt && again !== undefined && again !== body)",
    );
  }
  if (path !== "zcode/index.mjs") return source;
  // 上游 0.1.42 改成默认免费优先，不能改变已保存用户的计费路径。
  source = replacePinned(
    source,
    "providerOptions?.freeFirst !== undefined ? providerOptions.freeFirst !== false : options?.freeFirst !== false",
    "providerOptions?.freeFirst !== undefined ? providerOptions.freeFirst === true : options?.freeFirst === true",
  );
  // 新版允许未来计划完成登录，但目录的静态 fallback 仍会误报可用；同一次余额事实即可发布确定的空目录。
  source = replacePinned(
    source,
    "const gift = start ? await startPlan(s.jwt, s.device).catch(() => null) : known",
    "const gift = start ? await startPlan(s.jwt, s.device, true).catch(() => null) : known\n        if (start && gift?.coming) return {}",
  );
  // 首次失败的正文已读完；返回同一物理结果，恢复交给 Runner 重新准入。
  source = replacePinned(
    source,
    "const replayOnPlan = async () => {",
    `const replayOnPlan = async (failure, text) => {
              if (opts.routingSingleAttempt && failure) {
                // 赠额的 1113/1005 可藏在 HTTP 200；该分支只能是耗尽，不能伪装成成功。
                return new Response(text, { status: failure.status < 400 ? 429 : failure.status, headers: failure.headers })
              }`,
  );
  const replay = "return done(kept(await spentSaid(await replayOnPlan())))";
  if (source.split(replay).length !== 4)
    throw new Error("Pinned ZCode gift fallback branches no longer match");
  source = source.replaceAll(
    replay,
    "return done(kept(await spentSaid(await replayOnPlan(res, text))))",
  );
  source = replacePinned(
    source,
    'if (!freeGift || opts.signal?.aborted || e?.name === "AbortError") throw e',
    'if (opts.routingSingleAttempt || !freeGift || opts.signal?.aborted || e?.name === "AbortError") throw e',
  );
  // 一个 Worker 无法证明下次解析的代理出口相同；原 Recovery 才拥有跨请求冷却。
  source = replacePinned(
    source,
    "!alone && !edgeHeld() && !busyHeld() && !startFull(gateKey) && freeFirst",
    "!alone && (opts.routingSingleAttempt || (!edgeHeld() && !busyHeld() && !startFull(gateKey))) && freeFirst",
  );
  source = replacePinned(
    source,
    "if (start && edgeHeld())",
    "if (!opts.routingSingleAttempt && start && edgeHeld())",
  );
  source = replacePinned(
    source,
    "if (EDGE_PAGE.test(text)) edge.until",
    "if (!opts.routingSingleAttempt && EDGE_PAGE.test(text)) edge.until",
  );
  // 排队、全局 busy hold 和中止其他请求的权限属于 Host，不能由账号 Worker 夺取。
  source = replacePinned(
    source,
    "if (start && busyHeld())",
    "if (!opts.routingSingleAttempt && start && busyHeld())",
  );
  source = replacePinned(
    source,
    "if (start) {\n              own.slot",
    "if (start && !opts.routingSingleAttempt) {\n              own.slot",
  );
  return replacePinned(
    source,
    "start ? busyCap : undefined",
    "!opts.routingSingleAttempt && start ? busyCap : undefined",
  );
}
