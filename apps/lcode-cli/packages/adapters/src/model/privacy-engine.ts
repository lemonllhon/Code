import { createHmac, randomBytes } from "node:crypto";
import { findPrivacyMatches, escapePrivacyLiteral } from "@lcode/shared/privacy-rules";
import type { EffectiveProviderExecutionPolicy } from "@lcode/shared/provider-execution-policy";
import {
  compactPrivacyPrefix,
  loadPrivacyPrefix,
  privacyPrefixBytes,
  readPrivacyPrefix,
  type PrivacyEdit,
  type PrivacyPrefix,
} from "./privacy-prefix.js";

type Policy = EffectiveProviderExecutionPolicy["privacy"];
export interface PrivacyEngineState {
  seed: string;
  values: [string, string][];
  sent: [string, PrivacyPrefix][];
}
const PREFIX = "{{LCODE_";
const TOKEN = /\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/gu;
const MAX_BYTES = 8_000_000;
const MAX_MATCHES = 20_000;
type Span = { start: number; end: number; value: string; kind: string };
type Placeholder = { start: number; end: number; token: string };

function literalSpans(text: string, spans: Span[], placeholders: Placeholder[]): Span[] {
  const result: Span[] = [];
  let first = 0;
  const add = (start: number, end: number, kind: string) => {
    if (end <= start) return;
    if (result.length >= MAX_MATCHES) throw new Error("Privacy match budget exceeded");
    result.push({ start, end, kind, value: text.slice(start, end) });
  };
  for (const span of spans) {
    while (first < placeholders.length && placeholders[first]!.end <= span.start) first++;
    let start = span.start;
    for (let i = first; i < placeholders.length && placeholders[i]!.start < span.end; i++) {
      const token = placeholders[i]!;
      add(start, Math.min(token.start, span.end), span.kind);
      start = Math.max(start, token.end);
    }
    add(start, span.end, span.kind);
  }
  return result.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** 单一作用域的纯内容引擎；IO 由外层 owner 串行持久化，任何失败都不允许明文继续。 */
export class PrivacyEngine {
  readonly policy: Policy;
  readonly seed: string;
  private values = new Map<string, string>();
  private sent = new Map<string, PrivacyPrefix>();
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
      if (typeof source !== "string" || !/^[a-f0-9]{64}$/u.test(source))
        throw new Error("Invalid privacy prefix recovery");
      const prefix = loadPrivacyPrefix(target);
      if (
        prefix &&
        typeof prefix === "object" &&
        "edits" in prefix &&
        prefix.edits.some(([, , token]) => !engine.values.has(token))
      )
        throw new Error("Invalid privacy prefix recovery");
      engine.reserveBytes(Buffer.byteLength(source) + privacyPrefixBytes(prefix));
      engine.sent.set(source, prefix);
    }
    return engine;
  }
  snapshot(): PrivacyEngineState {
    return { seed: this.seed, values: [...this.values], sent: structuredClone([...this.sent]) };
  }
  get distinct(): number {
    return this.values.size;
  }
  private reserve(a: string, b: string) {
    this.reserveBytes(Buffer.byteLength(a) + Buffer.byteLength(b));
  }
  private reserveBytes(size: number) {
    if (this.bytes + size > MAX_BYTES) throw new Error("Privacy recovery budget exceeded");
    this.bytes += size;
  }
  ownsPlaceholders(text: string): boolean {
    if (text.length > MAX_BYTES) throw new Error("Privacy text budget exceeded");
    let count = 0;
    for (const match of text.matchAll(TOKEN)) {
      if (++count > MAX_MATCHES) throw new Error("Privacy match budget exceeded");
      if (!this.values.has(match[0])) return false;
    }
    return true;
  }
  /** 旧 reasoning 即使不能回放，也不能借 portable 投影绕过显式阻止规则。 */
  assertAllowed(text: string): void {
    if (text.length > MAX_BYTES) throw new Error("Privacy text budget exceeded");
    findPrivacyMatches(text, this.policy);
  }
  /** 不透明签名只能预览；不能为最终不会发送的正文注册映射或冻结历史前缀。 */
  preview(text: string): string {
    return this.project(text, false);
  }
  mask(text: string): string {
    return this.project(text, true);
  }
  private project(text: string, commit: boolean): string {
    if (text.length > MAX_BYTES) throw new Error("Privacy text budget exceeded");
    const placeholders: Placeholder[] = [];
    const expected = new Map<string, number>();
    for (const match of text.matchAll(TOKEN)) {
      if (!this.values.has(match[0])) throw new Error("Unknown privacy placeholder in input");
      if (placeholders.length >= MAX_MATCHES) throw new Error("Privacy match budget exceeded");
      placeholders.push({
        start: match.index!,
        end: match.index! + match[0].length,
        token: match[0],
      });
      expected.set(match[0], (expected.get(match[0]) ?? 0) + 1);
    }
    const sourceKey = createHmac("sha256", Buffer.from(this.seed, "hex"))
      .update(text)
      .digest("hex");
    if (this.sent.has(sourceKey)) {
      const cached = this.sent.get(sourceKey)!;
      const prior = readPrivacyPrefix(cached, text);
      const counts = new Map<string, number>();
      for (const match of prior.matchAll(TOKEN))
        counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
      // 旧投影会把 API_KEY={{已知占位符}} 的占位符前半截再次替换；只退休此类损坏缓存。
      if (
        [...expected].every(([token, count]) => (counts.get(token) ?? 0) >= count) &&
        [...counts.keys()].every((token) => this.values.has(token))
      ) {
        if (commit) {
          this.hits += (prior.match(TOKEN) ?? []).length;
          // 原因：旧缓存复制整份输出会在长会话耗尽恢复预算；只转换可无损重放的前缀。
          const compact = compactPrivacyPrefix(text, prior, this.values);
          if (compact !== undefined && privacyPrefixBytes(compact) <= privacyPrefixBytes(cached)) {
            this.bytes += privacyPrefixBytes(compact) - privacyPrefixBytes(cached);
            this.sent.set(sourceKey, compact);
          }
        }
        return prior;
      }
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
        if (spans.length > MAX_MATCHES) throw new Error("Privacy match budget exceeded");
      }
    }
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    let end = 0,
      result = "";
    // 占位符是协议原子，正则只能改写其外围明文；block 规则仍由上面的原规则检查。
    const edits: PrivacyEdit[] = [];
    for (const span of literalSpans(text, spans, placeholders)) {
      if (span.start < end) continue;
      const existing = this.tokens.get(span.value);
      const token =
        existing ??
        `{{LCODE_${span.kind}_${createHmac("sha256", Buffer.from(this.seed, "hex")).update(span.value).digest("hex").slice(0, 32)}}}`;
      const collision = this.values.get(token);
      if (collision !== undefined && collision !== span.value)
        throw new Error("Privacy placeholder collision");
      if (!existing && commit) {
        this.reserve(token, span.value);
        this.values.set(token, span.value);
        this.tokens.set(span.value, token);
      }
      result += text.slice(end, span.start) + token;
      edits.push([span.start, span.end, token]);
      end = span.end;
      if (commit) this.hits++;
    }
    result += text.slice(end);
    // 未命中只保存带密钥摘要，不复制原文；后续新发现也不能改写已发送历史前缀。
    if (commit) {
      const prior = this.sent.get(sourceKey);
      const prefix: PrivacyPrefix = result === text ? null : { edits };
      const delta =
        privacyPrefixBytes(prefix) -
        privacyPrefixBytes(prior ?? null) +
        (this.sent.has(sourceKey) ? 0 : Buffer.byteLength(sourceKey));
      if (this.bytes + delta > MAX_BYTES) throw new Error("Privacy recovery budget exceeded");
      this.bytes += delta;
      this.sent.set(sourceKey, prefix);
    }
    return result;
  }
  restore(text: string, strict = false, json = false): string {
    // 原因：已知映射的真实值可以含字面 LCODE 前缀；只验证模型给出的语法，不二次解释还原后的明文。
    if (strict && text.replace(TOKEN, "").includes(PREFIX))
      throw new Error("Unknown privacy placeholder");
    const restored = text.replace(TOKEN, (token) => {
      const value = this.values.get(token);
      if (value === undefined) {
        if (strict) throw new Error("Unknown privacy placeholder");
        return token;
      }
      return json ? JSON.stringify(value).slice(1, -1) : value;
    });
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
