import { queryLinks } from "./links.js";
import { queryAgentLookup } from "./agent-lookup.js";
import {
  applyCrossLanguageVueCoverage,
  prepareVueCrossLanguageSession,
  SCRIPT_LANGUAGE_IDS,
  stripBlockedRenamePreview,
  type VueCrossLanguageContext,
} from "./cross-language-vue.js";
import { queryEditPreview } from "./edit-preview.js";
import { queryWorkspaceDiagnostics } from "./workspace-diagnostics.js";
import { dirname, extname, join } from "node:path";
import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import {
  isRecord,
  LocationResults,
  LspError,
  translateResult,
  type readSource,
} from "./documents.js";
import { queryDiagnostics } from "./diagnostics.js";
import { isDeclarationLocation, queryHierarchy } from "./hierarchy.js";
import { openInferredProject, withCoverage } from "./inferred-project.js";
import { maybeRecoverIncompleteJavaSemanticResult } from "./java-incomplete-recovery.js";
import { queryDocumentSymbols, queryWorkspaceSymbols } from "./symbols.js";

export const REQUEST_MS = 30_000;
const INFERRED_PROJECT_OPS = new Set<LspQuery["operation"]>([
  "previewRename",
  "codeActions",
  "findReferences",
  "impact",
  "incomingCalls",
  "goToImplementation",
  "workspaceSymbol",
]);
const CROSS_FILE_COMPLETENESS_OPS = new Set<LspQuery["operation"]>([
  "previewRename",
  "codeActions",
  "workspaceDiagnostics",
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
  goToDeclaration: { method: "textDocument/declaration", capability: "declarationProvider" },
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

export { initialize } from "./initialize.js";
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
  const ext = extname(filePath).toLowerCase();
  const languageId = server.extensions[ext] ?? SCRIPT_LANGUAGE_IDS[ext];
  connection.notify("textDocument/didOpen", {
    textDocument: { uri: source.uri, text: source.text, languageId, version },
  });
  return {
    connection,
    caps,
    server,
    uri: source.uri,
    root: source.root,
    version,
    opened: [source.uri],
    javaComplete,
    rustWaited: false,
    basedpyrightWaited: false,
    inferredChecked: false,
  };
}

export function needsInferredProject(
  server: InstalledLspServer,
  operation: LspQuery["operation"],
): boolean {
  return Boolean(server.tsserverPath || server.id === "vue") && INFERRED_PROJECT_OPS.has(operation);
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
  let vueCross: VueCrossLanguageContext | undefined;
  const finish = async (result: LspResult): Promise<LspResult> => {
    const checked = vueCross?.active
      ? await applyCrossLanguageVueCoverage(
          session,
          { ...request, position },
          vueCross,
          result,
          deadline,
        )
      : result;
    if (
      server.waitForJava &&
      operation !== "documentSymbol" &&
      operation !== "diagnostics" &&
      (checked.status === "empty" || CROSS_FILE_COMPLETENESS_OPS.has(operation))
    ) {
      await connection.peekAnalysis?.(uri, version, deadline);
    }
    const rustIncomplete = Boolean(session.rustComplete && !session.rustComplete());
    const javaNotReady = Boolean(session.javaComplete && !session.javaComplete());
    const javaNonProject = Boolean(
      operation !== "documentSymbol" && connection.isJavaNonProjectUri?.(uri),
    );
    const preparedIncomplete = Boolean(
      connection.preparedWorkspaceIncomplete && operation !== "documentSymbol",
    );
    const javaIncomplete =
      (javaNotReady && (operation !== "documentSymbol" || checked.status === "empty")) ||
      javaNonProject ||
      preparedIncomplete;
    const brokenGoImport =
      server.projectRootMode === "go" &&
      checked.diagnostics?.some((item) => item.code === "BrokenImport");
    const styleScan =
      (operation === "findReferences" || operation === "impact") &&
      (server.id === "css" ||
        (server.id === "vue" &&
          checked.locations?.some((item) => /\.(css|scss|less)$/i.test(item.file_path))));
    const workspaceIncomplete =
      styleScan ||
      brokenGoImport ||
      javaIncomplete ||
      server.workspaceIncompleteOps === "all" ||
      (server.workspaceIncompleteOps === "cross_file" &&
        CROSS_FILE_COMPLETENESS_OPS.has(operation));
    let finalResult = checked;
    if (rustIncomplete || workspaceIncomplete) {
      const reasons = new Set(checked.reasons);
      if (rustIncomplete) reasons.add("rust_workspace_incomplete");
      if (workspaceIncomplete) reasons.add("workspace_incomplete");
      finalResult = { ...checked, status: "partial", reasons: [...reasons] };
    }
    return operation === "previewRename" && finalResult.status === "partial"
      ? stripBlockedRenamePreview(finalResult)
      : finalResult;
  };
  if (operation === "diagnostics")
    return finish(await queryDiagnostics(connection, caps, uri, version, deadline, offset));
  if (operation === "documentSymbol")
    return finish(await queryDocumentSymbols(connection, caps, uri, root, deadline, offset));
  const inferred = needsInferredProject(server, operation);
  if (operation === "workspaceSymbol") {
    if (!request.query)
      throw new LspError("invalid_position", "workspaceSymbol requires a non-empty query.");
    if (request.query.startsWith("link:")) return queryLinks(request.query, root, deadline, offset);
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
  vueCross = await prepareVueCrossLanguageSession(
    session,
    { ...request, position },
    source,
    deadline,
  );
  const coverage = inferred ? session.inferredCoverage : undefined;
  if (operation === "signatureHelp" || operation === "listMembers")
    return finish(
      await queryAgentLookup(connection, caps, { ...request, position }, uri, deadline),
    );
  if (operation === "previewRename" || operation === "codeActions") {
    const typescriptPath =
      server.typescriptPath ??
      (server.tsserverPath ? join(dirname(server.tsserverPath), "typescript.js") : undefined);
    return finish(
      withCoverage(
        await queryEditPreview(
          connection,
          caps,
          { ...request, position, workspaceRoot: root },
          uri,
          version,
          source.text,
          deadline,
          typescriptPath,
        ),
        coverage,
      ),
    );
  }
  if (operation === "workspaceDiagnostics")
    return finish(await queryWorkspaceDiagnostics(connection, caps, root, deadline));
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
    // 已确认工程不完整时保留降级信息。其余内部错误继续上抛，避免误判为能力缺失。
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
      if (
        degraded.reasons?.some(
          (reason) => reason === "workspace_incomplete" || reason === "rust_workspace_incomplete",
        )
      )
        return degraded;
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
