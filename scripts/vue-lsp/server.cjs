const fs = require("node:fs");
const { isAbsolute, relative, sep } = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { createConnection, TextDocumentSyncKind } = require("@volar/language-server/node");
const vuePlugin = require("@vue/typescript-plugin");
const ts = require("typescript");

const connection = createConnection();
const pluginName = "@vue/typescript-plugin";
const noop = () => {};
const isWindows = process.platform === "win32";
const MAX_WATCHED_FILES = 2048;
const MAX_WATCHED_DIRS = 512;
const watchedFiles = new Map();
const watchedDirs = new Map();
let watchedFileCount = 0;
let watchedDirCount = 0;
let watchOverflowed = false;
let needsProjectReload = false;
let hasOpenedOnce = false;

function normalizePathKey(filePath) {
  const unified = String(filePath).replaceAll("\\", "/");
  return isWindows ? unified.toLowerCase() : unified;
}

function skipWatch(path) {
  // 仅跳过只读内置 TS 标准库与构建缓存目录；保留项目依赖包（node_modules/<pkg>）的内存指纹跟踪，
  // 使整包目录替换与包内 .ts/.d.ts 入口修改即使在未收到精确文件事件时也能由 syncWatched 检出。
  return (
    /(?:^|[/\\])(?:\.git|language-servers[/\\]typescript[/\\]lib)(?:[/\\]|$)/i.test(path) ||
    /(?:^|[/\\])node_modules[/\\]\.(?:cache|vite|tmp|turbo|parcel-cache)(?:[/\\]|$)/i.test(path)
  );
}

function stampFile(path) {
  try {
    // 根因：仅比对 size:mtimeMs 在 Windows 粗粒度时间戳或 utimes 回写下容易碰撞，导致依赖改动被漏检。
    // 修复依据：采集 bigint 级 dev/ino/size/mtimeNs/ctimeNs，并结合 workspace/didChangeWatchedFiles 无条件驱动失效。
    const info = fs.statSync(path, { bigint: true });
    return info.isFile()
      ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
      : "";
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
  for (const entries of watchedFiles.values()) {
    for (const entry of entries) {
      const next = stampFile(entry.filePath);
      if (next === entry.stamp) continue;
      const kind = !next
        ? ts.FileWatcherEventKind.Deleted
        : !entry.stamp
          ? ts.FileWatcherEventKind.Created
          : ts.FileWatcherEventKind.Changed;
      entry.stamp = next;
      try {
        entry.callback(entry.filePath, kind);
      } catch {
        /* ignore stale watcher callback */
      }
    }
  }
  for (const entries of watchedDirs.values()) {
    for (const entry of entries) {
      const next = stampDir(entry.dirPath);
      if (next === entry.stamp) continue;
      entry.stamp = next;
      try {
        entry.callback(entry.dirPath);
      } catch {
        /* ignore stale directory watcher callback */
      }
    }
  }
}

let sequence = 0;
let opened;
let session;

function createTsSession() {
  watchedFiles.clear();
  watchedDirs.clear();
  watchedFileCount = 0;
  watchedDirCount = 0;
  watchOverflowed = false;
  needsProjectReload = false;
  sequence = 0;
  // 按需 stat 校验器避免持有系统文件监视句柄；超出容量或收到未登记路径变更时标记降级重载，绝不静默沿用过期索引。
  const next = new ts.server.Session({
    host: {
      ...ts.sys,
      setImmediate,
      clearImmediate,
      watchFile(filePath, callback) {
        if (skipWatch(filePath)) return { close: noop };
        if (watchedFileCount >= MAX_WATCHED_FILES) {
          watchOverflowed = true;
          return { close: noop };
        }
        const key = normalizePathKey(filePath);
        let bucket = watchedFiles.get(key);
        if (!bucket) {
          bucket = new Set();
          watchedFiles.set(key, bucket);
        }
        const entry = { filePath, callback, stamp: stampFile(filePath) };
        bucket.add(entry);
        watchedFileCount++;
        return {
          close: () => {
            if (!bucket.delete(entry)) return;
            watchedFileCount--;
            if (bucket.size === 0) watchedFiles.delete(key);
          },
        };
      },
      watchDirectory(dirPath, callback) {
        if (skipWatch(dirPath)) return { close: noop };
        if (watchedDirCount >= MAX_WATCHED_DIRS) {
          watchOverflowed = true;
          return { close: noop };
        }
        const key = normalizePathKey(dirPath);
        let bucket = watchedDirs.get(key);
        if (!bucket) {
          bucket = new Set();
          watchedDirs.set(key, bucket);
        }
        const entry = { dirPath, callback, stamp: stampDir(dirPath) };
        bucket.add(entry);
        watchedDirCount++;
        return {
          close: () => {
            if (!bucket.delete(entry)) return;
            watchedDirCount--;
            if (bucket.size === 0) watchedDirs.delete(key);
          },
        };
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
  next.executeCommand({
    type: "request",
    seq: ++sequence,
    command: "configure",
    arguments: {
      extraFileExtensions: [
        { extension: ".vue", isMixedContent: true, scriptKind: ts.ScriptKind.Deferred },
      ],
    },
  });
  return next;
}

function request(command, args) {
  return session.executeCommand({ type: "request", seq: ++sequence, command, arguments: args })
    .response;
}

connection.onInitialize(() => {
  hasOpenedOnce = false;
  session = createTsSession();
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

// 根因：此前未注册 didChangeWatchedFiles 处理器，notifyFilesChanged 与宿主机 fs.watch 通知均被忽略，
// 超过 2048 监视上限、同大小同时间戳改写或 node_modules 类型变更后复用会话持续交付旧结果。
// 修复依据：对已登记文件无条件回调 TS watcher（绕过时间戳碰撞），对未登记/溢出/node_modules 路径标记整会话重建。
connection.onDidChangeWatchedFiles(({ changes }) => {
  if (!Array.isArray(changes) || !session) return;
  let unmatched = false;
  for (const change of changes) {
    if (!change?.uri) continue;
    let filePath;
    try {
      filePath = fileURLToPath(change.uri);
    } catch {
      continue;
    }
    const key = normalizePathKey(filePath);
    const kind =
      change.type === 1
        ? ts.FileWatcherEventKind.Created
        : change.type === 3
          ? ts.FileWatcherEventKind.Deleted
          : ts.FileWatcherEventKind.Changed;
    const entries = watchedFiles.get(key);
    if (entries && entries.size > 0) {
      const nextStamp = stampFile(filePath);
      for (const entry of entries) {
        entry.stamp = nextStamp;
        try {
          entry.callback(entry.filePath, kind);
        } catch {
          /* ignore stale watcher callback */
        }
      }
    } else {
      unmatched = true;
    }
  }
  if (unmatched) needsProjectReload = true;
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
  // 若收到未登记/溢出文件变更，或内部监视表超出容量上限，均直接重建 TS Session 降级，绝不静默复用不完整监视状态。
  if (needsProjectReload || (watchOverflowed && hasOpenedOnce)) {
    session = createTsSession();
  } else {
    syncWatched();
  }
  hasOpenedOnce = true;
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
