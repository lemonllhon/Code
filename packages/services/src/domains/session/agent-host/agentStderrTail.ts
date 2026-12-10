/** 仅保存有界、已脱敏的诊断；长 native stack 不能挤掉已确认的 V8 OOM 标记。 */
export function createAgentStderrTail(options: {
  maxLines: number;
  maxLineChars: number;
  redact(line: string): string;
}) {
  const tail: string[] = [];
  let lineCount = 0,
    fatalMemoryLine: string | undefined;
  return {
    append(line: string) {
      lineCount++;
      const redacted = options.redact(line);
      const bounded =
        redacted.length > options.maxLineChars
          ? redacted.slice(0, options.maxLineChars) + "…[truncated]"
          : redacted;
      if (/^FATAL ERROR:.*(?:heap|memory|allocation)/i.test(bounded)) fatalMemoryLine = bounded;
      tail.push(bounded);
      if (tail.length > options.maxLines) tail.shift();
    },
    snapshot() {
      return {
        lineCount,
        tail:
          fatalMemoryLine && !tail.includes(fatalMemoryLine)
            ? [fatalMemoryLine, ...tail.slice(Math.max(0, tail.length - options.maxLines + 1))]
            : [...tail],
      };
    },
  };
}
