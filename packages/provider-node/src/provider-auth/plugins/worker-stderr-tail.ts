const MAX_LINES = 8;
const MAX_TOTAL_CHARS = 1024;
const MAX_LINE_CHARS = 200;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, "Bearer [REDACTED]"],
  [/\b(?:sk|pk|rk|ak|ghp|gho|ghu|ghs|glpat|xox[baprs])-[A-Za-z0-9._-]{8,}/giu, "[REDACTED_KEY]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/gu, "[REDACTED_JWT]"],
  [
    /\b(authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)\s*[:=]\s*([^\s,;'"`]{4,})/giu,
    "$1=[REDACTED]",
  ],
  [
    /([?&](?:token|key|api_key|apikey|access_token|refresh_token|secret|code)=)[^&\s]+/giu,
    "$1[REDACTED]",
  ],
  [/[A-Za-z]:\\Users\\[^\\\s"'`<>|]+(?:\\[^\s"'`<>|]+)*/giu, "<local-path>"],
  [/\/(?:Users|home)\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]+)*/gu, "<local-path>"],
];

/** 对 Worker stderr 诊断尾行脱敏，避免 Token、Cookie 或宿主本地路径跨边界泄漏。 */
export function redactWorkerDiagnosticText(raw: string): string {
  let out = raw.replace(/\r/gu, "").trim();
  if (!out) return "";
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.length > MAX_LINE_CHARS ? `${out.slice(0, MAX_LINE_CHARS - 3)}...` : out;
}

/** 有界收集 Worker stderr 脱敏尾行，用于非零退出时补充根因线索而不阻塞退出。 */
export class WorkerStderrTail {
  private readonly lines: string[] = [];
  private partial = "";
  private totalChars = 0;

  append(chunk: Buffer | string): void {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const combined = this.partial + text;
    const parts = combined.split(/\r?\n/u);
    this.partial = parts.pop() ?? "";
    if (this.partial.length > MAX_LINE_CHARS * 2) {
      this.pushLine(this.partial);
      this.partial = "";
    }
    for (const part of parts) this.pushLine(part);
  }

  summary(): string {
    const tail = [...this.lines];
    if (this.partial.trim()) {
      const cleaned = redactWorkerDiagnosticText(this.partial);
      if (cleaned) tail.push(cleaned);
    }
    return tail.slice(-MAX_LINES).join(" | ").slice(-MAX_TOTAL_CHARS);
  }

  exitError(prefix: string, code: number): Error {
    const tail = code !== 0 ? this.summary() : "";
    return new Error(tail ? `${prefix}: ${tail}` : prefix);
  }

  private pushLine(raw: string): void {
    const cleaned = redactWorkerDiagnosticText(raw);
    if (!cleaned) return;
    this.lines.push(cleaned);
    this.totalChars += cleaned.length;
    while (this.lines.length > MAX_LINES || this.totalChars > MAX_TOTAL_CHARS) {
      const dropped = this.lines.shift();
      if (!dropped) break;
      this.totalChars -= dropped.length;
    }
  }
}
