const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 4096;
const MAX_STACK_FRAMES = 64;
const MAX_STAT_FIELDS = 64;

interface HostFatalErrorDiagnostic {
  type: string;
  location: string;
  reportByteLength: number;
  reportStatus: "parsed" | "invalid" | "oversized";
  truncated: boolean;
  header?: Record<string, unknown> & { componentVersions?: Record<string, string> };
  javascriptStack?: { message?: string; stack?: string[] };
  nativeStack?: { pc?: string; symbol?: string }[];
  javascriptHeap?: Record<string, unknown> & {
    heapSpaces?: Record<string, Record<string, number>>;
  };
  resourceUsage?: Record<string, number>;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Node report 含完整 env/argv；仅把定位崩溃所需的投影交给既有日志，禁止原文回退。 */
export function createHostFatalErrorDiagnostic(
  type: string,
  location: string,
  report: string,
): HostFatalErrorDiagnostic {
  let truncated = false;
  const text = (value: unknown): string | undefined => {
    if (typeof value !== "string") return;
    if (value.length > MAX_TEXT_LENGTH) truncated = true;
    return value.slice(0, MAX_TEXT_LENGTH);
  };
  const diagnostic: HostFatalErrorDiagnostic = {
    type: text(type) ?? "FatalError",
    location: text(location) ?? "",
    reportByteLength: Buffer.byteLength(report),
    reportStatus: "invalid",
    truncated,
  };
  if (diagnostic.reportByteLength > MAX_REPORT_BYTES)
    return { ...diagnostic, reportStatus: "oversized", truncated: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(report);
  } catch {
    return diagnostic;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return diagnostic;
  const source = record(parsed);
  const entries = (value: unknown) => {
    const all = Object.entries(record(value));
    if (all.length > MAX_STAT_FIELDS) truncated = true;
    return all.slice(0, MAX_STAT_FIELDS);
  };
  const numericStats = (value: unknown): Record<string, number> =>
    Object.fromEntries(
      entries(value).filter(
        (entry): entry is [string, number] =>
          entry[0].length <= 128 && typeof entry[1] === "number" && Number.isFinite(entry[1]),
      ),
    );
  const strings = (value: unknown, keys: readonly string[]): Record<string, string> => {
    const fields = record(value);
    return Object.fromEntries(
      keys.flatMap((key) => {
        const result = text(fields[key]);
        return result === undefined ? [] : [[key, result]];
      }),
    );
  };
  const frames = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) return [];
    if (value.length > MAX_STACK_FRAMES) truncated = true;
    return value.slice(0, MAX_STACK_FRAMES);
  };
  const header = record(source.header);
  const stack = record(source.javascriptStack);
  const heap = record(source.javascriptHeap);
  const numericHeaderKeys = ["reportVersion", "processId", "threadId", "wordSize"];
  const headerKeys = [
    "event",
    "trigger",
    "dumpEventTime",
    "dumpEventTimeStamp",
    "nodejsVersion",
    "arch",
    "platform",
    "wordSize",
    "osName",
    "osRelease",
    "osVersion",
    "osMachine",
  ];
  const componentKeys = ["node", "v8", "electron", "uv", "openssl", "zlib", "modules", "napi"];
  const projection = {
    ...diagnostic,
    reportStatus: "parsed" as const,
    header: {
      ...strings(header, headerKeys),
      ...numericStats(Object.fromEntries(numericHeaderKeys.map((key) => [key, header[key]]))),
      componentVersions: strings(header.componentVersions, componentKeys),
    },
    javascriptStack: {
      message: text(stack.message),
      stack: frames(stack.stack).flatMap((frame) => {
        const result = text(frame);
        return result === undefined ? [] : [result];
      }),
    },
    nativeStack: frames(source.nativeStack)
      .map((frame) => strings(frame, ["pc", "symbol"]))
      .filter((frame) => Object.keys(frame).length > 0),
    javascriptHeap: {
      ...numericStats(heap),
      heapSpaces: Object.fromEntries(
        entries(heap.heapSpaces)
          .filter(([key]) => key.length <= 128)
          .map(([key, value]) => [key, numericStats(value)]),
      ),
    },
    resourceUsage: numericStats(source.resourceUsage),
  };
  return { ...projection, truncated };
}
