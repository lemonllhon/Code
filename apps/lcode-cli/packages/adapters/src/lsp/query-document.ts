import { extname } from "node:path";
import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import {
  isRecord,
  LocationResults,
  LspError,
  malformed,
  translateResult,
  type readSource,
} from "./documents.js";
import { queryDiagnostics } from "./diagnostics.js";
import { isDeclarationLocation, queryHierarchy } from "./hierarchy.js";
import { openInferredProject, withCoverage } from "./inferred-project.js";
import { maybeRecoverIncompleteJavaSemanticResult } from "./java-incomplete-recovery.js";
import { queryDocumentSymbols, queryWorkspaceSymbols } from "./symbols.js";

const INITIALIZE_MS = 15_000;
export const REQUEST_MS = 30_000;
const INFERRED_PROJECT_OPS = new Set<LspQuery["operation"]>([
  "findReferences",
  "impact",
  "incomingCalls",
  "goToImplementation",
  "workspaceSymbol",
]);
const CROSS_FILE_COMPLETENESS_OPS = new Set<LspQuery["operation"]>([
  "findReferences",
  "impact",
  "goToImplementation",
  "incomingCalls",
  "outgoingCalls",
  "supertypes",
  "subtypes",
  "workspaceSymbol",
]);
const operations = {
  goToDefinition: { method: "textDocument/definition", capability: "definitionProvider" },
  goToTypeDefinition: {
    method: "textDocument/typeDefinition",
    capability: "typeDefinitionProvider",
  },
  goToImplementation: {
    method: "textDocument/implementation",
    capability: "implementationProvider",
  },
  findReferences: { method: "textDocument/references", capability: "referencesProvider" },
  hover: { method: "textDocument/hover", capability: "hoverProvider" },
};

export async function initialize(
  connection: LanguageConnection,
  signal: AbortSignal,
  server: InstalledLspServer,
) {
  const { workspaceFolders } = connection;
  const response = await connection.request(
    "initialize",
    {
      processId: process.pid,
      rootUri: workspaceFolders[0]!.uri,
      workspaceFolders,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        ...(server.waitForRust ? { experimental: { serverStatusNotification: true } } : {}),
        workspace: {
          configuration: true,
          workspaceFolders: true,
          didChangeWatchedFiles: { dynamicRegistration: false },
          symbol: { dynamicRegistration: false },
        },
        textDocument: {
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
          publishDiagnostics: { versionSupport: true },
          documentSymbol: {
            dynamicRegistration: false,
            hierarchicalDocumentSymbolSupport: true,
          },
          callHierarchy: { dynamicRegistration: false },
          typeHierarchy: { dynamicRegistration: false },
          definition: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          implementation: { linkSupport: true },
          hover: { contentFormat: ["plaintext", "markdown"] },
        },
      },
      initializationOptions:
        connection.initializationOptions ??
        server.initializationOptions ?? {
          disableAutomaticTypingAcquisition: true,
          ...(server.tsserverPath
            ? { tsserver: { path: server.tsserverPath, useSyntaxServer: "never" } }
            : {}),
        },
    },
    AbortSignal.any([signal, AbortSignal.timeout(INITIALIZE_MS)]),
  );
  if (!isRecord(response) || !isRecord(response.capabilities)) return malformed();
  const caps = response.capabilities;
  if (caps.positionEncoding !== undefined && caps.positionEncoding !== "utf-16")
    throw new LspError("unsupported_encoding", "The server must support UTF-16 coordinates.");
  const sync = caps.textDocumentSync;
  if (sync !== 1 && sync !== 2 && !(isRecord(sync) && sync.openClose === true))
    throw new LspError(
      "unsupported_operation",
      "The server must support opening and closing documents.",
    );
  connection.notify("initialized", {});
  return caps;
}

export type OpenedSource = Omit<Awaited<ReturnType<typeof readSource>>, "position"> & {
  position?: LspQuery["position"];
};

export interface OpenedDocumentSession {
  readonly connection: LanguageConnection;
  readonly caps: Record<string, unknown>;
  readonly server: InstalledLspServer;
  readonly uri: string;
  readonly root: string;
  readonly version: number;
  readonly opened: string[];
  rustComplete?: () => boolean;
  javaComplete?: () => boolean;
  rustWaited: boolean;
  basedpyrightWaited: boolean;
  inferredChecked: boolean;
  inferredCoverage?: Awaited<ReturnType<typeof openInferredProject>>;
}

export function createOpenedDocumentSession(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  server: InstalledLspServer,
  source: Pick<OpenedSource, "uri" | "root">,
  version: number,
  opened: string[],
  javaComplete?: () => boolean,
): OpenedDocumentSession {
  return {
    connection,
    caps,
    server,
    uri: source.uri,
    root: source.root,
    version,
    opened,
    javaComplete,
    rustWaited: false,
    basedpyrightWaited: false,
    inferredChecked: false,
  };
}

export async function openTrackedDocumentSession(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  server: InstalledLspServer,
  filePath: string,
  source: OpenedSource,
  version: number,
  signal: AbortSignal,
): Promise<OpenedDocumentSession> {
  // JDT LS 须在 didOpen 前等待 ServiceReady 完成 Maven 多模块导入，否则早期 didOpen 会把模块文件误判为 non-project file。
  const javaComplete = server.waitForJava
    ? await connection.waitForJava(AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]))
    : undefined;
  const languageId = server.extensions[extname(filePath).toLowerCase()];
  connection.notify("textDocument/didOpen", {
    textDocument: { uri: source.uri, text: source.text, languageId, version },
  });
  const opened = [source.uri];
  return createOpenedDocumentSession(
    connection,
    caps,
    server,
    source,
    version,
    opened,
    javaComplete,
  );
}

export function needsInferredProject(
  server: InstalledLspServer,
  operation: LspQuery["operation"],
): boolean {
  return Boolean(server.tsserverPath) && INFERRED_PROJECT_OPS.has(operation);
}

export async function ensureInferredProject(
  session: OpenedDocumentSession,
  source: OpenedSource,
  deadline: AbortSignal,
): Promise<void> {
  if (session.inferredChecked) return;
  const { connection, server, version, opened } = session;
  session.inferredCoverage = await openInferredProject(server, source, deadline, (document) => {
    connection.notify("textDocument/didOpen", { textDocument: { ...document, version } });
    opened.push(document.uri);
  });
  session.inferredChecked = true;
}

export async function executeOpenedQuery(
  session: OpenedDocumentSession,
  request: LspQuery,
  source: OpenedSource,
  deadline: AbortSignal,
): Promise<LspResult> {
  const { connection, caps, server, uri, root, version } = session;
  const { operation, offset = 0 } = request;
  const position = source.position ?? request.position;
  if (server.waitForRust && !session.rustWaited) {
    session.rustComplete = await connection.waitForRust(deadline);
    session.rustWaited = true;
  }
  const finish = async (result: LspResult): Promise<LspResult> => {
    if (
      server.waitForJava &&
      operation !== "documentSymbol" &&
      operation !== "diagnostics" &&
      (result.status === "empty" || CROSS_FILE_COMPLETENESS_OPS.has(operation))
    ) {
      await connection.peekAnalysis?.(uri, version, deadline);
    }
    const rustIncomplete = Boolean(session.rustComplete && !session.rustComplete());
    const javaNotReady = Boolean(session.javaComplete && !session.javaComplete());
    const javaNonProject = Boolean(
      operation !== "documentSymbol" && connection.isJavaNonProjectUri?.(uri),
    );
    // 修复依据：当合成工程存在未落盘的外部父 POM 或依赖 JAR 时，非空 diagnostics / hover / 跳转同样缺少第三方类型事实，
    // 除纯单文件语法树 documentSymbol 外均须标为 partial + workspace_incomplete，避免把缺依赖连锁报错误判为项目代码缺陷。
    const preparedIncomplete = Boolean(
      connection.preparedWorkspaceIncomplete && operation !== "documentSymbol",
    );
    const javaIncomplete =
      (javaNotReady && (operation !== "documentSymbol" || result.status === "empty")) ||
      javaNonProject ||
      preparedIncomplete;
    const workspaceIncomplete =
      javaIncomplete ||
      server.workspaceIncompleteOps === "all" ||
      (server.workspaceIncompleteOps === "cross_file" &&
        CROSS_FILE_COMPLETENESS_OPS.has(operation));
    if (!rustIncomplete && !workspaceIncomplete) return result;
    const reasons = new Set(result.reasons);
    if (rustIncomplete) reasons.add("rust_workspace_incomplete");
    if (workspaceIncomplete) reasons.add("workspace_incomplete");
    return { ...result, status: "partial", reasons: [...reasons] };
  };
  if (operation === "diagnostics")
    return finish(await queryDiagnostics(connection, caps, uri, version, deadline, offset));
  if (operation === "documentSymbol")
    return finish(await queryDocumentSymbols(connection, caps, uri, root, deadline, offset));
  const inferred = needsInferredProject(server, operation);
  if (operation === "workspaceSymbol") {
    if (!request.query)
      throw new LspError("invalid_position", "workspaceSymbol requires a non-empty query.");
    if (server.basedpyright && !session.basedpyrightWaited) {
      await connection.waitForAnalysis(uri, version, deadline);
      session.basedpyrightWaited = true;
    }
    if (inferred) await ensureInferredProject(session, source, deadline);
    return finish(
      withCoverage(
        await queryWorkspaceSymbols(connection, caps, request.query, root, deadline, offset),
        inferred ? session.inferredCoverage : undefined,
      ),
    );
  }
  if (
    server.basedpyright &&
    !session.basedpyrightWaited &&
    operation !== "hover" &&
    operation !== "goToDefinition"
  ) {
    await connection.waitForAnalysis(uri, version, deadline);
    session.basedpyrightWaited = true;
  }
  if (inferred) await ensureInferredProject(session, source, deadline);
  const coverage = inferred ? session.inferredCoverage : undefined;
  if (!(operation in operations)) {
    const hierarchyPrimary = await queryHierarchy(
      connection,
      caps,
      { ...request, position },
      uri,
      root,
      deadline,
      Boolean(server.basedpyright),
    );
    const recovered = await maybeRecoverIncompleteJavaSemanticResult(
      session,
      { ...request, position },
      source.text,
      position,
      hierarchyPrimary,
      deadline,
    );
    return finish(withCoverage(recovered, coverage));
  }
  const { method, capability } = operations[operation as keyof typeof operations];
  if (caps[capability] !== true && !isRecord(caps[capability]))
    throw new LspError(
      "unsupported_operation",
      "The selected language server does not support this operation.",
    );
  const params = { textDocument: { uri }, position };
  let value: unknown;
  try {
    value = await connection.request(
      method,
      {
        ...params,
        ...(operation === "findReferences" ? { context: { includeDeclaration: true } } : {}),
      },
      deadline,
    );
  } catch (error) {
    // 修复依据：当外部依赖缺失导致变量类型未解析时，JDT LS TypeDefinitionHandler 会返回 JSON-RPC -32603 (server_error)；
    // 降级为结构化 partial 结果（不完整工作区标 workspace_incomplete，其余标 unsupported），避免整个请求或批查崩溃。
    if (
      operation === "goToTypeDefinition" &&
      error instanceof LspError &&
      error.code === "server_error"
    ) {
      const degraded = await finish({
        operation,
        status: "partial",
        locations: [],
        truncated: false,
        omitted: 0,
      });
      const reasons = new Set(degraded.reasons);
      if (!reasons.has("workspace_incomplete") && !reasons.has("rust_workspace_incomplete")) {
        reasons.add("unsupported");
      }
      return { ...degraded, status: "partial", reasons: [...reasons] };
    }
    throw error;
  }
  if (server.basedpyright && operation === "goToImplementation" && Array.isArray(value)) {
    // basedpyright 将接口本身也视为可赋值类型，按定义位置排除声明。
    const definition = await connection.request("textDocument/definition", params, deadline);
    const results = new LocationResults(root, deadline);
    const declarations = results.scan(
      Array.isArray(definition) ? definition : definition ? [definition] : [],
    );
    if (!results.canRequest() || results.reasons.has("request_limit"))
      return results.finish(operation, offset);
    await results.navigation(value, false, undefined, isDeclarationLocation(declarations));
    return results.finish(operation, offset);
  }
  const translated = await translateResult(operation, value, root, deadline, offset);
  const recovered = await maybeRecoverIncompleteJavaSemanticResult(
    session,
    { ...request, position },
    source.text,
    position,
    translated,
    deadline,
  );
  return finish(withCoverage(recovered, coverage));
}

export async function queryDocument(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  server: InstalledLspServer,
  request: LspQuery,
  source: OpenedSource,
  version: number,
  signal: AbortSignal,
): Promise<LspResult> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
  const session = await openTrackedDocumentSession(
    connection,
    caps,
    server,
    request.filePath,
    source,
    version,
    signal,
  );
  try {
    return await executeOpenedQuery(session, request, source, deadline);
  } finally {
    if (!connection.failure)
      for (const documentUri of session.opened.reverse())
        connection.notify("textDocument/didClose", { textDocument: { uri: documentUri } });
  }
}
