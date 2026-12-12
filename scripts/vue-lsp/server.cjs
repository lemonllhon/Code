const { isAbsolute, relative, sep } = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { createConnection, TextDocumentSyncKind } = require("@volar/language-server/node");
const vuePlugin = require("@vue/typescript-plugin");
const ts = require("typescript");

const connection = createConnection();
const pluginName = "@vue/typescript-plugin";
const noop = () => {};
const noWatcher = () => ({ close: noop });
// A single query owns this entire process. No watch, plugin probing or typings installer.
const session = new ts.server.Session({
  host: {
    ...ts.sys,
    setImmediate,
    clearImmediate,
    watchFile: noWatcher,
    watchDirectory: noWatcher,
    write: noop,
    require: (_, name) =>
      name === pluginName
        ? { module: vuePlugin }
        : { error: new Error("Project plugins are disabled") },
  },
  globalPlugins: [pluginName],
  allowLocalPluginLoads: false,
  cancellationToken: ts.server.nullCancellationToken,
  typingsInstaller: ts.server.nullTypingsInstaller,
  useSingleInferredProject: false,
  useInferredProjectPerProjectRoot: true,
  byteLength: Buffer.byteLength,
  hrtime: process.hrtime,
  canUseEvents: false,
  logger: {
    info: noop,
    msg: noop,
    perftrc: noop,
    startGroup: noop,
    endGroup: noop,
    hasLevel: () => false,
    loggingEnabled: () => false,
  },
});

let sequence = 0;
let opened;
function request(command, args) {
  return session.executeCommand({ type: "request", seq: ++sequence, command, arguments: args })
    .response;
}

connection.onInitialize(() => {
  request("configure", {
    extraFileExtensions: [
      { extension: ".vue", isMixedContent: true, scriptKind: ts.ScriptKind.Deferred },
    ],
  });
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Full,
      definitionProvider: true,
      implementationProvider: true,
      referencesProvider: true,
      hoverProvider: true,
    },
  };
});

connection.onDidOpenTextDocument(({ textDocument }) => {
  const { uri, languageId, text } = textDocument;
  const path = fileURLToPath(uri);
  const local = relative(process.cwd(), path);
  if (
    opened ||
    languageId !== "vue" ||
    !/\.vue$/i.test(path) ||
    isAbsolute(local) ||
    local.startsWith(`..${sep}`)
  )
    throw new Error("Expected a workspace Vue component");
  const file = path.replaceAll("\\", "/");
  request("open", {
    file,
    fileContent: text,
    projectRootPath: process.cwd().replaceAll("\\", "/"),
  });
  // The plugin registers this private command only after its project has loaded.
  const project = request("_vue:projectInfo", { file, needFileNameList: false });
  if (project?.configFileName && !project.languageServiceDisabled) opened = { uri, file };
});

function closeDocument() {
  if (opened) request("close", { file: opened.file });
  opened = undefined;
}
connection.onDidCloseTextDocument(closeDocument);
connection.onShutdown(closeDocument);

function location({ textDocument, position }) {
  if (!opened || opened.uri !== textDocument.uri) throw new Error("Vue project is not ready");
  return { file: opened.file, line: position.line + 1, offset: position.character + 1 };
}

const position = ({ line, offset }) => ({ line: line - 1, character: offset - 1 });
const range = ({ start, end }) => ({ start: position(start), end: position(end) });
const locations = (items) =>
  items?.map((item) => ({ uri: pathToFileURL(item.file).href, range: range(item) })) ?? [];

// Never accept tsserver command names or argument objects from JSON-RPC.
connection.onDefinition((params) => locations(request("definition", location(params))));
connection.onImplementation((params) => locations(request("implementation", location(params))));
connection.onReferences((params) => locations(request("references", location(params))?.refs));
connection.onHover((params) => {
  const info = request("_vue:quickinfo", location(params));
  if (!info) return null;
  const value = [info.displayString, info.documentation].filter(Boolean).join("\n");
  return { contents: { kind: "plaintext", value }, range: range(info) };
});
connection.listen();
