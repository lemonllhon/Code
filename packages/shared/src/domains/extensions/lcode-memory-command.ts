export interface LCodeMemoryCommand {
  kind: "memory" | "learn";
  focus: string;
}

/** 命令展开、排队准入和历史证据过滤必须使用同一个识别边界。 */
export function parseLCodeMemoryCommand(input: string): LCodeMemoryCommand | undefined {
  const match = /^\/(memory|learn\s+--memory)(?:\s+([\s\S]*))?$/iu.exec(input.trim());
  if (!match) return;
  const focus = match[2] ?? "";
  if (match[1]!.toLowerCase() === "memory") return { kind: "memory", focus };
  if (!/^(?:--|-[a-z])/iu.test(focus)) return { kind: "learn", focus };
}
