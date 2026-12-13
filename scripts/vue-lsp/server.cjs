const fs = require("node:fs");
const { isAbsolute, relative, sep } = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { createConnection, TextDocumentSyncKind } = require("@volar/language-server/node");
const vuePlugin = require("@vue/typescript-plugin");
const ts = require("typescript");

const connection = createConnection();
const pluginName = "@vue/typescript-plugin";
const noop = () => {};
const MAX_WATCHED_FILES = 2048;
const MAX_WATCHED_DIRS = 256;
const watchedFiles = new Map();
const watchedDirs = new Map();

function skipWatch(path) {
  return /(?:^|[/\\])node_modules(?:[/\\]|$)/i.test(path);
}

function stampFile(path) {
  try {
    const info = fs.statSync(path);
    return info.isFile() ? `${info.size}:${info.mtimeMs}` : "";
  } catch {
    return "";
  }
}

function stampDir(path) {
  try {
    return fs.readdirSync(path).sort().join("\0");
  } catch {
    return "";
  }
}

function syncWatched() {
  for (const [filePath, entry] of watchedFiles) {
    const next = stampFile(filePath);
    if (next === entry.stamp) continue;
    const kind = !next
      ? ts.FileWatcherEventKind.Deleted
      : !entry.stamp
        ? ts.FileWatcherEventKind.Created
        : ts.FileWatcherEventKind.Changed;
    entry.stamp = next;
    try {
      entry.callback(filePath, kind);
    } catch {
      /* ignore stale watcher callback */
    }
  }
  for (const [dirPath, entry] of watchedDirs) {
    const next = stampDir(dirPath);
    if (next === entry.stamp) continue;
    entry.stamp = next;
    try {
      entry.callback(dirPath);
    } catch {
      /* ignore stale directory watcher callback */
    }
  }
}

// 按需 stat 校验器避免持有系统文件监视句柄，同时保证复用会话时外部依赖修改立即可见。
const session = new ts.server.Session({
  host: {
    ...ts.sys,
    setImmediate,
    clearImmediate,
    watchFile(filePath, callback) {
      if (skipWatch(filePath) || watchedFiles.size >= MAX_WATCHED_FILES) return { close: noop };
      watchedFiles.set(filePath, { callback, stamp: stampFile(filePath) });
      return { close: () => watchedFiles.delete(filePath) };
    },
    watchDirectory(dirPath, callback) {
      if (skipWatch(dirPath) || watchedDirs.size >= MAX_WATCHED_DIRS) return { close: noop };
      watchedDirs.set(dirPath, { callback, stamp: stampDir(dirPath) });
      return { close: () => watchedDirs.delete(dirPath) };
    },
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
      typeDefinitionProvider: true,
      implementationProvider: true,
      referencesProvider: true,
      hoverProvider: true,
      callHierarchyProvider: true,
      diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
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
  syncWatched();
  const file = path.replaceAll("\\", "/");
  request("open", {
    file,
    fileContent: text,
    projectRootPath: process.cwd().replaceAll("\\", "/"),
  });
  // 同时兼容含 tsconfig.json 与无配置推断项目的 Vue 工程；仅当插件未加载或显式禁用时拒绝。
  const project = request("_vue:projectInfo", { file, needFileNameList: false });
  if (project && !project.languageServiceDisabled) opened = { uri, file };
});

function closeDocument() {
  if (opened) request("close", { file: opened.file });
  opened = undefined;
}
connection.onDidCloseTextDocument(closeDocument);
connection.onShutdown(closeDocument);

function requireOpened(uri) {
  if (!opened || opened.uri !== uri) throw new Error("Vue project is not ready");
  return opened;
}

function location({ textDocument, position }) {
  const current = requireOpened(textDocument.uri);
  return { file: current.file, line: position.line + 1, offset: position.character + 1 };
}

const position = ({ line, offset }) => ({ line: line - 1, character: offset - 1 });
const range = ({ start, end }) => ({ start: position(start), end: position(end) });
const locations = (items) =>
  items?.map((item) => ({ uri: pathToFileURL(item.file).href, range: range(item) })) ?? [];

const SYMBOL_KINDS = {
  module: 2,
  class: 5,
  method: 6,
  property: 7,
  constructor: 9,
  enum: 10,
  interface: 11,
  function: 12,
  var: 13,
  let: 13,
  const: 14,
  "local var": 13,
  "local function": 12,
  type: 26,
};
const symbolKind = (kind) => SYMBOL_KINDS[kind] ?? 13;

function toCallItem(item) {
  if (!item?.file || !item.span || !item.selectionSpan) return null;
  return {
    name: item.name,
    kind: symbolKind(item.kind),
    uri: pathToFileURL(item.file).href,
    range: range(item.span),
    selectionRange: range(item.selectionSpan),
  };
}

function callLocation(item) {
  if (!item?.uri || !item.selectionRange?.start) throw new Error("Invalid call hierarchy item");
  const file = fileURLToPath(item.uri);
  const local = relative(process.cwd(), file);
  if (isAbsolute(local) || local.startsWith(`..${sep}`))
    throw new Error("Call hierarchy item outside workspace");
  return {
    file: file.replaceAll("\\", "/"),
    line: item.selectionRange.start.line + 1,
    offset: item.selectionRange.start.character + 1,
  };
}

const DIAGNOSTIC_PHASES = [
  "syntacticDiagnosticsSync",
  "semanticDiagnosticsSync",
  "suggestionDiagnosticsSync",
];
const SEVERITY = { error: 1, warning: 2, message: 3, suggestion: 4 };

// Never accept tsserver command names or argument objects from JSON-RPC.
connection.onDefinition((params) => locations(request("definition", location(params))));
connection.onTypeDefinition((params) => locations(request("typeDefinition", location(params))));
connection.onImplementation((params) => locations(request("implementation", location(params))));
connection.onReferences((params) => locations(request("references", location(params))?.refs));
connection.onHover((params) => {
  const info = request("_vue:quickinfo", location(params));
  if (!info) return null;
  const value = [info.displayString, info.documentation].filter(Boolean).join("\n");
  return { contents: { kind: "plaintext", value }, range: range(info) };
});
connection.onRequest("textDocument/prepareCallHierarchy", (params) => {
  const raw = request("prepareCallHierarchy", location(params));
  const list = !raw ? [] : Array.isArray(raw) ? raw : [raw];
  return list.map(toCallItem).filter(Boolean);
});
connection.onRequest("callHierarchy/incomingCalls", ({ item }) => {
  const raw = request("provideCallHierarchyIncomingCalls", callLocation(item)) ?? [];
  return raw
    .map((entry) => {
      const from = toCallItem(entry.from);
      return from ? { from, fromRanges: (entry.fromSpans ?? []).map(range) } : null;
    })
    .filter(Boolean);
});
connection.onRequest("callHierarchy/outgoingCalls", ({ item }) => {
  const raw = request("provideCallHierarchyOutgoingCalls", callLocation(item)) ?? [];
  return raw
    .map((entry) => {
      const to = toCallItem(entry.to);
      return to ? { to, fromRanges: (entry.fromSpans ?? []).map(range) } : null;
    })
    .filter(Boolean);
});
connection.onRequest("textDocument/diagnostic", (params) => {
  const current = requireOpened(params.textDocument.uri);
  const items = [];
  for (const phase of DIAGNOSTIC_PHASES) {
    const entries = request(phase, { file: current.file, includeLinePosition: true }) ?? [];
    for (const entry of entries) {
      if (!entry?.startLocation || !entry?.endLocation) continue;
      const message = entry.message ?? entry.text;
      if (typeof message !== "string" || !message) continue;
      items.push({
        range: { start: position(entry.startLocation), end: position(entry.endLocation) },
        severity: SEVERITY[entry.category] ?? 1,
        code: entry.code,
        source: "vue",
        message,
      });
    }
  }
  return { kind: "full", items };
});
connection.listen();
