import { ModelErrorCode, ModelProtocolError } from "@lcode/contracts";

/**
 * 连续空白字符上限（32 KiB）：覆盖真实工具调用中合理缩进（上游 134 万次实测最长仅 189 字符），
 * 而在模型陷入数百万空格/换行死循环时数秒内熔断，且不带 HTTP 状态码、绝不冷却健康账号。
 */
export const TOOL_ARGS_BLANK_LOOP_LIMIT = 1 << 15; // 32,768

interface BlankRunState {
  count: number;
  esc: boolean;
  unicodeDigits: number;
  unicodeValue: number;
}

function hexDigitValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  return -1;
}

function isBlankCodePoint(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/**
 * 跟踪流式工具参数中的连续空白字符（含 JSON 字符串内转义 `\n` / `\t` / `\r` / `\u0020`），
 * 严格区分字面 `\\n`（连续双反斜杠复位计数）与转义换行，防止对 Windows 路径或转义代码误报。
 */
export class StreamingToolArgsBlankLoopGuard {
  private readonly states = new Map<string, BlankRunState>();
  private readonly limit: number;

  constructor(limit = TOOL_ARGS_BLANK_LOOP_LIMIT) {
    this.limit = limit;
  }

  feed(toolCallId: string, delta: string, jsonEscaped = true): void {
    if (!delta) return;
    let state = this.states.get(toolCallId);
    if (!state) {
      state = { count: 0, esc: false, unicodeDigits: 0, unicodeValue: 0 };
      this.states.set(toolCallId, state);
    }
    for (let i = 0; i < delta.length; i++) {
      const code = delta.charCodeAt(i);
      if (state.unicodeDigits > 0) {
        const hex = hexDigitValue(code);
        if (hex < 0) {
          state.unicodeDigits = 0;
          state.unicodeValue = 0;
          state.count = 0;
          continue;
        }
        state.unicodeValue = (state.unicodeValue << 4) | hex;
        state.unicodeDigits++;
        if (state.unicodeDigits <= 4) continue;
        state.unicodeDigits = 0;
        if (isBlankCodePoint(state.unicodeValue)) {
          state.count++;
        } else {
          state.count = 0;
        }
        state.unicodeValue = 0;
      } else if (state.esc) {
        state.esc = false;
        // 'n' (110), 't' (116), 'r' (114) 为 JSON 空白转义；'\\' (92) 表示字面反斜杠，立即归零。
        if (code === 0x6e || code === 0x74 || code === 0x72) {
          state.count++;
        } else if (code === 0x75) {
          state.unicodeDigits = 1;
          state.unicodeValue = 0;
          continue;
        } else {
          state.count = 0;
        }
      } else if (jsonEscaped && code === 0x5c) {
        state.esc = true;
        continue;
      } else if (isBlankCodePoint(code)) {
        state.count++;
      } else {
        state.count = 0;
      }

      if (state.count >= this.limit) {
        throw new ModelProtocolError(
          ModelErrorCode.InvalidModelResponse,
          `Model stream aborted by loop guard after ${state.count} consecutive whitespace characters in tool arguments.`,
          {
            loopGuard: "tool_args_blank_run",
            reason: "invalid_request",
            retryable: false,
            toolCallId,
          },
        );
      }
    }
  }

  delete(toolCallId: string): void {
    this.states.delete(toolCallId);
  }

  clear(): void {
    this.states.clear();
  }
}
