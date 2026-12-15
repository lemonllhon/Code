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
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Full,
      definitionProvider: true,
      typeDefinitionProvider: true,
      implementationProvider: true,
      referencesProvider: true,
      hoverProvider: true,
      signatureHelpProvider: { triggerCharacters: ["(", ","] },
      completionProvider: { triggerCharacters: ["."] },
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      renameProvider: { prepareProvider: true },
      codeActionProvider: { codeActionKinds: ["quickfix"] },
      callHierarchyProvider: true,
      diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
    },
  };
});

// 根因：此前未注册 didChangeWatchedFiles 处理器，notifyFilesChanged 与宿主机 fs.watch 通知均被忽略，
// 超过 2048 监视上限、同大小同时间戳改写或 node_modules 类型变更后复用会话持续交付旧结果。
// 修复依据：对已登记文件无条件回调 TS watcher（绕过时间戳碰撞），对未登记/溢出/node_modules 路径标记整会话重建。
connection.onDidChangeWatchedFiles(({ changes }) => {
  if (Array.isArray(changes)) require("./vue-styles.cjs").invalidateConsumers(changes);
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
  opened = {
    uri,
    file: path.replaceAll("\\", "/"),
    version: textDocument.version,
    text,
    semantic: false,
  };
});

// documentSymbol 只读当前 SFC。原先 didOpen 强制构建整个工程，首查符号也要等待依赖索引。
function openSemanticProject(current) {
  if (!session || needsProjectReload || watchOverflowed) {
    session = createTsSession();
  } else {
    syncWatched();
  }
  // 只有打开和插件校验均成功后才允许复用，异常时下一请求须重建。
  needsProjectReload = true;
  const { file, text } = current;
  request("open", {
    file,
    fileContent: text,
    projectRootPath: process.cwd().replaceAll("\\", "/"),
  });
  // 同时兼容含 tsconfig.json 与无配置推断项目的 Vue 工程；仅当插件未加载或显式禁用时拒绝。
  const project = request("_vue:projectInfo", { file, needFileNameList: false });
  if (!project || project.languageServiceDisabled) throw new Error("Vue project is not ready");
  current.semantic = true;
  needsProjectReload = false;
}

function semanticRequest(command, args) {
  if (!opened) throw new Error("Expected an open Vue component");
  if (!opened.semantic) openSemanticProject(opened);
  return request(command, args);
}

// 仅声明 Full 但忽略 didChange 会让复用中的诊断读取旧快照。TS change 使用旧文本的一基结束位置。
connection.onDidChangeTextDocument(({ textDocument, contentChanges }) => {
  if (
    !opened ||
    opened.uri !== textDocument.uri ||
    !Number.isSafeInteger(textDocument.version) ||
    textDocument.version <= opened.version
  )
    return;
  const current = opened;
  const reload = needsProjectReload;
  opened = undefined;
  needsProjectReload = true;
  const [change] = contentChanges;
  if (contentChanges.length !== 1 || change.range != null || typeof change.text !== "string")
    return;
  if (current.semantic) {
    const lines = current.text.split(/\r\n?|\n/);
    request("change", {
      file: current.file,
      line: 1,
      offset: 1,
      endLine: lines.length,
      endOffset: lines.at(-1).length + 1,
      insertString: change.text,
    });
  }
  opened = { ...current, version: textDocument.version, text: change.text };
  needsProjectReload = reload;
});

function closeDocument() {
  if (opened?.semantic) request("close", { file: opened.file });
  opened = undefined;
}
connection.onDidCloseTextDocument(({ textDocument }) => {
  if (opened?.uri === textDocument.uri) closeDocument();
});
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

require("./handlers.cjs")({
  connection,
  currentDocument: () => opened,
  requireOpened,
  location,
  request: semanticRequest,
  position,
  range,
  locations,
});
connection.listen();
