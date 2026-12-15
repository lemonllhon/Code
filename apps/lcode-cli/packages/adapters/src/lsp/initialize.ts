import type { LanguageConnection } from "./connection.js";
import type { InstalledLspServer } from "./server.js";
import { isRecord, malformed, LspError } from "./documents.js";
const INITIALIZE_MS = 15000;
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
          declaration: { linkSupport: true },
          rename: { prepareSupport: true },
          codeAction: {
            codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix"] } },
            resolveSupport: { properties: ["edit"] },
            dataSupport: true,
            disabledSupport: true,
          },
          completion: { completionItem: { snippetSupport: false } },
          signatureHelp: {
            signatureInformation: {
              parameterInformation: { labelOffsetSupport: true },
              activeParameterSupport: true,
            },
          },
          definition: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          implementation: { linkSupport: true },
          hover: { contentFormat: ["plaintext", "markdown"] },
        },
      },
      initializationOptions: connection.initializationOptions ??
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
