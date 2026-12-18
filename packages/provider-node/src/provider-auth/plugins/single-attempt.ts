/** 原 worker operation 的物理派发许可；鉴权刷新不借用模型许可，失败不恢复。 */
export class PluginSingleAttempt {
  constructor(private readonly channel?: string) {}
  private used = false;
  violated = false;
  private firstFailure?: { status: number; headers: Headers };
  claim(method: string, path: string): boolean {
    if (method.toUpperCase() !== "POST") return false;
    // Cursor 已打开的同一 Run 用 append 递交工具结果，它不是第二个模型 Run。
    if (this.channel === "cursor" && path === "/aiserver.v1.BidiService/BidiAppend" && this.used)
      return false;
    if (this.used) {
      this.violated = true;
      throw Object.assign(new Error("Routing single attempt exhausted"), {
        code: "routing-single-attempt-exhausted",
      });
    }
    this.used = true;
    return true;
  }
  observe(status: number, headers: Headers): void {
    if (status >= 400 && !this.firstFailure)
      this.firstFailure = { status, headers: new Headers(headers) };
  }
  preserve(response: Response): Response {
    // 仅放行固定 Qoder 对 10605 的 busy 归一化；其他渠道仍保留首个物理失败，避免 Cursor 丢状态/Retry-After。
    if (
      (this.channel === "zai" || this.channel === "bigmodel") &&
      !this.violated &&
      response.status === 429 &&
      response.headers.get("x-lcode-zcode-plan-refusal") === "1113"
    ) {
      return response;
    }
    const qoderBusy =
      ["qoder", "qoder-cn", "qoder-team"].includes(this.channel ?? "") &&
      !this.violated &&
      response.status === 503 &&
      response.headers.has("retry-after");
    // 已确认的每日额度被厂商以 401/403 表达；恢复时保留这个具体事实，不能把账号移出池。
    if (
      ["qoder", "qoder-cn", "qoder-team"].includes(this.channel ?? "") &&
      !this.violated &&
      response.status === 429 &&
      response.headers.get("x-lcode-qoder-allowance") === "exhausted"
    ) {
      const headers = new Headers(response.headers);
      headers.delete("x-lcode-qoder-allowance");
      return new Response(response.body, { status: 429, headers });
    }
    // Cursor Free 计划模型限制由上游 429/resource_exhausted 归一化为 403；在未违规单次派发下保留 403 与模型级标记。
    if (
      this.channel === "cursor" &&
      !this.violated &&
      response.status === 403 &&
      response.headers.get("x-lcode-cursor-model-refusal") === "true"
    ) {
      return response;
    }
    // MiniMax 1008 为单模型付费门槛拒绝，归一化为 403 模型级拒绝时需剥离内部头并在未违规单次派发下保留 403，避免误冷却整账号。
    if (
      ["minimax", "minimax-cn", "minimax-code", "minimax-code-cn", "minimax-code-global"].includes(
        this.channel ?? "",
      ) &&
      !this.violated &&
      response.status === 403 &&
      response.headers.get("x-lcode-minimax-model-refusal") === "true"
    ) {
      const headers = new Headers(response.headers);
      headers.delete("x-lcode-minimax-model-refusal");
      return new Response(response.body, { status: 403, statusText: response.statusText, headers });
    }
    if (qoderBusy || !this.firstFailure || response.status < 400) return response;
    const headers = new Headers(response.headers);
    for (const key of ["retry-after", "x-ratelimit-scope", "ratelimit-scope"]) {
      const value = this.firstFailure.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
    return new Response(response.body, { status: this.firstFailure.status, headers });
  }
  failure(): Response {
    const failure = this.firstFailure;
    if (!failure)
      throw Object.assign(new Error("Routing dispatch outcome is unconfirmed"), {
        code: "routing-single-attempt-exhausted",
      });
    // 插件可能已消费首个 body；保留原 HTTP/Retry-After 事实，不能返回后续未派发重试的伪响应。
    const headers = new Headers(failure.headers);
    for (const key of ["content-encoding", "content-length", "transfer-encoding"])
      headers.delete(key);
    headers.set("content-type", "application/json");
    return new Response(
      JSON.stringify({
        error: { message: "Provider request failed", code: "routing-single-attempt-exhausted" },
      }),
      { status: failure.status, headers },
    );
  }
}
