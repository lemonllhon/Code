import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { isRecord, LocationResults, LspError, malformed, range } from "./documents.js";

const MAX_PREPARED_ITEMS = 64;
const MAX_EXPANSIONS = 8;
const MAX_NAME_LENGTH = 256;

function supported(provider: unknown) {
  return provider === true || isRecord(provider);
}

function requireProvider(provider: unknown) {
  if (!supported(provider))
    throw new LspError(
      "unsupported_operation",
      "The selected language server does not support this operation.",
    );
}

function items(value: unknown): unknown[] {
  if (value === null) return [];
  if (!Array.isArray(value)) return malformed();
  return value;
}

function symbolName(name: string) {
  // 部分服务用完整文件路径作为顶层调用者名称。只投影符号名，不带路径和控制字符。
  if (/[/\u005c\p{Cc}]/u.test(name)) return;
  return name
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "");
}

async function selection(results: LocationResults, item: unknown) {
  if (!isRecord(item) || typeof item.name !== "string") return malformed();
  range(item.range);
  const location = await results.resolve(item.uri, item.selectionRange);
  if (!location) return;
  const name = symbolName(item.name);
  return name ? { ...location, name } : location;
}

function direction(operation: LspQuery["operation"]) {
  switch (operation) {
    case "incomingCalls":
      return { field: "from", relation: "caller" } as const;
    case "outgoingCalls":
      return { field: "to", relation: "callee" } as const;
    case "supertypes":
      return { field: undefined, relation: "supertype" } as const;
    case "subtypes":
      return { field: undefined, relation: "subtype" } as const;
    default:
      throw new LspError("unsupported_operation", "Unsupported hierarchy operation.");
  }
}

export function isDeclarationLocation(definitions: unknown[]) {
  const key = (location: unknown) => {
    if (!isRecord(location)) return;
    const span = location.targetSelectionRange ?? location.range;
    if (!isRecord(span) || !isRecord(span.start)) return;
    return JSON.stringify([
      location.targetUri ?? location.uri,
      span.start.line,
      span.start.character,
    ]);
  };
  const declarations = new Set(definitions.map(key));
  declarations.delete(undefined);
  return (item: unknown) => declarations.has(key(item));
}

/** Runs inside the slot owning didOpen/didClose; prepared items never leave this connection. */
export async function queryHierarchy(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  request: LspQuery,
  uri: string,
  root: string,
  signal: AbortSignal,
  basedpyright = false,
): Promise<LspResult> {
  signal.throwIfAborted();
  const { operation, position, offset = 0 } = request;
  const params = { textDocument: { uri }, position };
  const results = new LocationResults(root, signal);
  if (operation === "impact") {
    requireProvider(caps.referencesProvider);
    const references = await connection.request(
      "textDocument/references",
      { ...params, context: { includeDeclaration: true } },
      signal,
    );
    await results.navigation(references, true, "reference");
    if (!supported(caps.implementationProvider)) results.reasons.add("unsupported");
    else if (results.canRequest()) {
      const implementations = await connection.request(
        "textDocument/implementation",
        params,
        signal,
      );
      let exclude: ((item: unknown) => boolean) | undefined;
      if (basedpyright && Array.isArray(implementations)) {
        // 根因：basedpyright 的 textDocument/implementation 会把抽象/协议声明本身返回，impact 未排除声明会覆盖其 reference 关系为 implementation。
        // 修复依据：与 goToImplementation 共用 isDeclarationLocation 排除声明本身，仅将具体实现标记为 implementation。
        const definition = await connection.request("textDocument/definition", params, signal);
        const declarations = results.scan(
          Array.isArray(definition) ? definition : definition ? [definition] : [],
        );
        if (!results.canRequest() || results.reasons.has("request_limit")) {
          return results.finish(operation, offset);
        }
        exclude = isDeclarationLocation(declarations);
      }
      await results.navigation(implementations, false, "implementation", exclude);
    }
    return results.finish(operation, offset);
  }

  const { field, relation } = direction(operation);
  requireProvider(field ? caps.callHierarchyProvider : caps.typeHierarchyProvider);
  const prepare = field ? "textDocument/prepareCallHierarchy" : "textDocument/prepareTypeHierarchy";
  const method = `${field ? "callHierarchy" : "typeHierarchy"}/${operation}`;
  const prepared = items(await connection.request(prepare, params, signal));
  const expanded = new Set<string>();
  if (prepared.length > MAX_PREPARED_ITEMS) results.reasons.add("request_limit");
  for (const item of prepared.slice(0, MAX_PREPARED_ITEMS)) {
    const target = await selection(results, item);
    if (!target) continue;
    const key = JSON.stringify([target.file_path, target.range.start]);
    if (expanded.has(key)) continue;
    if (expanded.size >= MAX_EXPANSIONS) {
      results.reasons.add("request_limit");
      break;
    }
    if (!results.canRequest()) break;
    expanded.add(key);
    const neighbors = items(await connection.request(method, { item }, signal));
    for (const edge of results.scan(neighbors)) {
      if (!isRecord(edge)) return malformed();
      const location = await selection(results, field ? edge[field] : edge);
      if (location) results.add({ ...location, relation });
    }
  }
  return results.finish(operation, offset);
}
