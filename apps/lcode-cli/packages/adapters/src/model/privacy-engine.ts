import { createHmac, randomBytes } from "node:crypto";
import { findPrivacyMatches, escapePrivacyLiteral } from "@lcode/shared/privacy-rules";
import type { EffectiveProviderExecutionPolicy } from "@lcode/shared/provider-execution-policy";

type Policy = EffectiveProviderExecutionPolicy["privacy"];
export interface PrivacyEngineState {
  seed: string;
  values: [string, string][];
  sent: [string, string | null][];
}
const PREFIX = "{{LCODE_";
const TOKEN = /\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/gu;
const MAX_BYTES = 8_000_000;
type Span = { start: number; end: number; value: string; kind: string };

/** 单一作用域的纯内容引擎；IO 由外层 owner 串行持久化，任何失败都不允许明文继续。 */
export class PrivacyEngine {
  readonly policy: Policy;
  readonly seed: string;
  private values = new Map<string, string>();
  private sent = new Map<string, string | null>();
  private tokens = new Map<string, string>();
  private bytes = 0;
  hits = 0;
  constructor(policy: Policy, seed = randomBytes(32).toString("hex")) {
    this.policy = policy;
    this.seed = seed;
  }
  static restore(policy: Policy, state: PrivacyEngineState): PrivacyEngine {
    if (
      !/^[a-f0-9]{64}$/u.test(state.seed) ||
      !Array.isArray(state.values) ||
      !Array.isArray(state.sent)
    )
      throw new Error("Invalid privacy recovery state");
    const engine = new PrivacyEngine(policy, state.seed);
    for (const [token, value] of state.values) {
      if (typeof value !== "string" || !new RegExp(`^${TOKEN.source}$`, "u").test(token))
        throw new Error("Invalid privacy recovery mapping");
      engine.reserve(token, value);
      engine.values.set(token, value);
      engine.tokens.set(value, token);
    }
    for (const [source, target] of state.sent) {
      if (
        typeof source !== "string" ||
        !/^[a-f0-9]{64}$/u.test(source) ||
        (target !== null && typeof target !== "string")
      )
        throw new Error("Invalid privacy prefix recovery");
      engine.reserve(source, target ?? "");
      engine.sent.set(source, target);
    }
    return engine;
  }
  snapshot(): PrivacyEngineState {
    return { seed: this.seed, values: [...this.values], sent: [...this.sent] };
  }
  get distinct(): number {
    return this.values.size;
  }
  private reserve(a: string, b: string) {
    const size = Buffer.byteLength(a) + Buffer.byteLength(b);
    if (this.bytes + size > MAX_BYTES) throw new Error("Privacy recovery budget exceeded");
    this.bytes += size;
  }
  mask(text: string): string {
    if (text.length > MAX_BYTES) throw new Error("Privacy text budget exceeded");
    const sourceKey = createHmac("sha256", Buffer.from(this.seed, "hex"))
      .update(text)
      .digest("hex");
    if (this.sent.has(sourceKey)) {
      const prior = this.sent.get(sourceKey);
      if (prior) this.hits += (prior.match(TOKEN) ?? []).length;
      return prior ?? text;
    }
    if (text.includes(PREFIX)) {
      for (const token of text.match(TOKEN) ?? [])
        if (!this.values.has(token)) throw new Error("Unknown privacy placeholder in input");
    }
    const spans: Span[] = findPrivacyMatches(text, this.policy);
    if (this.tokens.size) {
      const re = new RegExp(
        [...this.tokens.keys()]
          .sort((a, b) => b.length - a.length)
          .map(escapePrivacyLiteral)
          .join("|"),
        "gu",
      );
      for (const match of text.matchAll(re)) {
        if (this.policy.allow.some((v) => v.toLowerCase() === match[0].toLowerCase())) continue;
        spans.push({
          start: match.index!,
          end: match.index! + match[0].length,
          value: match[0],
          kind: "KNOWN",
        });
        if (spans.length > 20000) throw new Error("Privacy match budget exceeded");
      }
    }
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    let end = 0,
      result = "";
    for (const span of spans) {
      if (span.start < end) continue;
      const existing = this.tokens.get(span.value);
      const token =
        existing ??
        `{{LCODE_${span.kind}_${createHmac("sha256", Buffer.from(this.seed, "hex")).update(span.value).digest("hex").slice(0, 32)}}}`;
      const collision = this.values.get(token);
      if (collision !== undefined && collision !== span.value)
        throw new Error("Privacy placeholder collision");
      if (!existing) {
        this.reserve(token, span.value);
        this.values.set(token, span.value);
        this.tokens.set(span.value, token);
      }
      result += text.slice(end, span.start) + token;
      end = span.end;
      this.hits++;
    }
    result += text.slice(end);
    // 未命中只保存带密钥摘要，不复制原文；后续新发现也不能改写已发送历史前缀。
    this.reserve(sourceKey, result === text ? "" : result);
    this.sent.set(sourceKey, result === text ? null : result);
    return result;
  }
  restore(text: string, strict = false, json = false): string {
    const restored = text.replace(TOKEN, (token) => {
      const value = this.values.get(token);
      if (value === undefined) {
        if (strict) throw new Error("Unknown privacy placeholder");
        return token;
      }
      return json ? JSON.stringify(value).slice(1, -1) : value;
    });
    if (strict && restored.includes(PREFIX)) throw new Error("Unknown privacy placeholder");
    return restored;
  }
}

export class PrivacyTextRestorer {
  private tail = "";
  constructor(
    private engine: PrivacyEngine,
    private json = false,
  ) {}
  push(text: string): string {
    const value = this.tail + text;
    const start = value.lastIndexOf("{{");
    let cut = value.length;
    if (start >= 0 && !value.slice(start).includes("}}") && value.length - start < 128) cut = start;
    else
      for (let n = Math.min(PREFIX.length - 1, value.length); n > 0; n--)
        if (PREFIX.startsWith(value.slice(-n))) {
          cut = value.length - n;
          break;
        }
    this.tail = value.slice(cut);
    return this.engine.restore(value.slice(0, cut), false, this.json);
  }
  finish(): string {
    const value = this.tail;
    this.tail = "";
    return this.engine.restore(value, false, this.json);
  }
}
