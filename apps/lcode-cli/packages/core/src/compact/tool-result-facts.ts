const SCAN_CHARACTERS = 32_768;
const MAX_FACTS = 6;
const MAX_FACT_CHARACTERS = 140;
const STATUS_KEYS = [
  "exitCode",
  "exit_code",
  "status",
  "success",
  "passed",
  "failed",
  "tests",
  "errors",
  "warnings",
  "total",
  "totalMatches",
  "truncated",
];

/** Extract only explicit facts from bounded windows; never infer a successful command. */
export function toolResultFacts(
  content: string,
  structured: unknown,
  toolName?: string,
): string | undefined {
  if (!["Bash", "BashBatch", "Grep", "Glob", "WebSearch"].includes(toolName ?? ""))
    return undefined;
  const facts: string[] = [];
  const add = (value: unknown) => {
    if (typeof value !== "string" || facts.length >= MAX_FACTS) return;
    const text = value.trim().slice(0, MAX_FACT_CHARACTERS);
    if (text && !facts.includes(text)) facts.push(text);
  };
  const search = toolName !== "Bash" && toolName !== "BashBatch";
  const record =
    structured && !Array.isArray(structured) && typeof structured === "object"
      ? (structured as Record<string, unknown>)
      : undefined;
  if (record) {
    for (const key of STATUS_KEYS) {
      const value = record[key];
      if (typeof value === "number" || typeof value === "boolean" || typeof value === "string")
        add(`${key}: ${value}`);
    }
  }
  if (search) {
    const matches = Array.isArray(structured)
      ? structured
      : (record?.matches ?? record?.files ?? record?.results);
    if (Array.isArray(matches)) {
      add(`matches: array(${matches.length})`);
      for (const match of matches.slice(0, MAX_FACTS)) {
        if (typeof match === "string") add(match);
        else if (match && typeof match === "object") {
          const path = match.path ?? match.file ?? match.filePath ?? match.url;
          if (typeof path === "string")
            add(
              `${path}${typeof match.line === "number" ? `:${match.line}` : ""} ${typeof match.text === "string" ? match.text : ""}`,
            );
        }
      }
    }
  }
  const source =
    typeof record?.stdout === "string"
      ? record.stdout
      : typeof record?.output === "string"
        ? record.output
        : content;
  // 末尾优先：测试/构建的总计通常在末尾；窗口外的诊断仍只能通过回查获取。
  const windows = [
    source.slice(-SCAN_CHARACTERS),
    source.slice(0, SCAN_CHARACTERS),
    typeof record?.stderr === "string" ? record.stderr.slice(-SCAN_CHARACTERS) : "",
  ];
  for (const window of windows) {
    for (const line of window.split(/\r?\n/u)) {
      if (facts.length >= MAX_FACTS) break;
      if (
        search ||
        /(?:\b(?:error|failed|failures?|passed|tests?|warnings?|exit code|built|build succeeded)\b|失败|通过|错误)/iu.test(
          line,
        )
      )
        add(line);
    }
  }
  return facts.length
    ? `Observed ${search ? "search matches" : "command diagnostics"} (partial): ${facts.join("; ")}`
    : undefined;
}
