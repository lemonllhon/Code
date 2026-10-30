/** 只规范化 Node 堆选项，保留 require/loader 等其它选项的原始引号。 */
export function parseRuntimeHeapOptions(value = "") {
  const tokens = value.match(/(?:[^\s"]+|"(?:\\.|[^"\\])*")+/g) ?? [];
  const preserved: string[] = [];
  let oldMb: number | undefined, totalMb: number | undefined, percentage: number | undefined;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!.replace(/^"(.*)"$/, "$1");
    const [rawName, inline] = token.split("=", 2);
    const name = rawName!.replaceAll("_", "-");
    if (
      !/^--(?:max-old-space-size(?:-percentage)?|max-semi-space-size|max-heap-size|initial-old-space-size|initial-heap-size)$/.test(
        name,
      )
    ) {
      preserved.push(tokens[index]!);
      continue;
    }
    const raw = inline ?? tokens[++index]?.replace(/^"(.*)"$/, "$1");
    const number = Number(raw);
    if (raw === undefined || !Number.isFinite(number) || number < 0)
      throw new Error("Invalid Node heap option");
    if (number === 0) continue;
    if (name === "--max-old-space-size") oldMb = number;
    else if (name === "--max-heap-size") totalMb = number;
    else if (name === "--max-old-space-size-percentage") {
      if (number > 100) throw new Error("Invalid Node heap percentage");
      percentage = number;
    }
  }
  return { preserved: preserved.join(" "), oldMb, totalMb, percentage };
}

export function configuredRuntimeHeapMb(
  nodeOptions: string | undefined,
  availableBytes: number,
): number {
  const options = parseRuntimeHeapOptions(nodeOptions);
  return Math.min(
    // percentage 在 Node 中优先于 old-space；这里同样只采用最后的有效配置。
    options.percentage === undefined
      ? (options.oldMb ?? Infinity)
      : ((availableBytes / 1024 / 1024) * options.percentage) / 100,
    options.totalMb === undefined ? Infinity : Math.max(1, options.totalMb - 48),
  );
}

export function normalizeRuntimeHeapOptions(
  nodeOptions: string | undefined,
  heapMb: number,
): string {
  const { preserved } = parseRuntimeHeapOptions(nodeOptions);
  // 原因：继承的百分比/max-heap/young 参数能够绕过 old-space 或放大工具进程内存。
  return `${preserved} --max-old-space-size=${Math.max(1, Math.floor(heapMb))} --max-semi-space-size=16`.trim();
}
