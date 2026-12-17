const { relative } = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { resolveWithinWorkspaceDir } = require("./path-utils.cjs");
const vueSource = require("./vue-source.cjs");
const { scriptContracts, templateBindings } = require("./component-contracts.cjs");
const ts = require("typescript");

const componentCandidates = require("./component-candidates.cjs");
module.exports = function registerHandlers({
  connection,
  currentDocument,
  requireOpened,
  location,
  request,
  position,
  range,
  locations,
}) {
  const SYMBOL_KINDS = {
    module: 2,
    class: 5,
    method: 6,
    property: 7,
    constructor: 9,
    enum: 10,
    interface: 11,
    function: 12,
    const: 14,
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
    const resolvedFile = resolveWithinWorkspaceDir(fileURLToPath(item.uri));
    if (!resolvedFile) throw new Error("Call hierarchy item outside workspace");
    return {
      file: resolvedFile.replaceAll("\\", "/"),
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
  const display = (parts) => parts?.map((part) => part.text).join("") ?? "";
  connection.onSignatureHelp((params) => {
    const result = request("signatureHelp", location(params), params.textDocument.uri);
    if (!result) return null;
    return {
      activeSignature: result.selectedItemIndex,
      activeParameter: result.argumentIndex,
      signatures: result.items.map((item) => {
        const parameters = item.parameters.map((param) => ({
          label: display(param.displayParts),
          documentation: display(param.documentation),
        }));
        return {
          label:
            display(item.prefixDisplayParts) +
            parameters.map((param) => param.label).join(display(item.separatorDisplayParts)) +
            display(item.suffixDisplayParts),
          parameters,
          documentation: display(item.documentation),
        };
      }),
    };
  });
  connection.onCompletion((params) => {
    const result = request("completionInfo", location(params), params.textDocument.uri);
    if (!result?.isMemberCompletion) return [];
    const kinds = { method: 2, function: 3, property: 10, "enum member": 20 };
    return {
      isIncomplete: !!result.isIncomplete,
      items: result.entries
        .filter((entry) => !entry.name.startsWith("__VLS_"))
        .map((entry) => ({ label: entry.name, kind: kinds[entry.kind] ?? 6 })),
    };
  });

  function collectTopLevelScriptSymbols(source, offset, record) {
    function add(node, kind) {
      // storeToRefs 等调用常返回解构绑定，实际使用点引用的是本地别名。
      if (node.name && ts.isBindingPattern(node.name)) {
        for (const element of node.name.elements)
          if (ts.isBindingElement(element)) add(element, kind);
        return;
      }
      if (!node.name || !ts.isIdentifier(node.name)) return;
      record(node.name.text, kind, offset + node.name.getStart(source), offset + node.name.end);
    }
    for (const node of source.statements) {
      if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) add(decl, 13);
      } else if (ts.isFunctionDeclaration(node)) add(node, 12);
      else if (ts.isClassDeclaration(node)) add(node, 5);
      else if (ts.isInterfaceDeclaration(node)) add(node, 11);
      else if (ts.isTypeAliasDeclaration(node)) add(node, 26);
      else if (ts.isEnumDeclaration(node)) add(node, 10);
    }
  }

  // Volar 的 navtree 对 script setup 可返回空树。直接解析 SFC 源块，保留原始 UTF-16 坐标。
  function scriptSymbols({ text, uri, file, isVue }, root) {
    const symbols = [];
    const lineStarts = ts.computeLineStarts(text);
    const coordinate = (index) => ts.computeLineAndCharacterOfPosition(lineStarts, index);
    function record(name, kind, start, end) {
      const span = { start: coordinate(start), end: coordinate(end) };
      symbols.push({ name, kind, location: { uri, range: span } });
    }
    if (!isVue) {
      const kind = /\.[tj]sx$/i.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      collectTopLevelScriptSymbols(
        ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind),
        0,
        record,
      );
      return symbols;
    }
    for (const block of root.children) {
      if (block.tag === "template") templateBindings(block, record);
      if (block.tag !== "script") continue;
      const content = block.children[0]?.loc;
      if (!content) continue;
      const jsx = block.props.some(
        (prop) => prop.name === "lang" && /^(t|j)sx$/.test(prop.value?.content),
      );
      const source = ts.createSourceFile(
        "script.ts",
        content.source,
        ts.ScriptTarget.Latest,
        false,
        jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const offset = content.start.offset;
      scriptContracts(
        source,
        offset,
        record,
        block.props.some((prop) => prop.name === "setup"),
      );
      collectTopLevelScriptSymbols(source, offset, record);
    }
    return symbols;
  }
  // didChange 会替换打开的快照对象。按对象缓存，防止旧块坐标污染同 URI 的新版本。
  const snapshots = new WeakMap();
  function snapshot(doc) {
    let state = snapshots.get(doc);
    if (!state) {
      const source = vueSource(doc.text);
      let styles;
      let starts;
      state = {
        root: source.root,
        styles: (cursor) => {
          if (!source.styles.length && !source.imports.length) return undefined;
          // 脚本和普通模板表达式不需要创建 CSS 语法树。
          if (cursor && !styles) {
            starts ??= ts.computeLineStarts(doc.text);
            const offset = starts[cursor.line] + cursor.character;
            if (
              !source.imports.some(
                (item) => offset >= item.at && offset < item.at + item.path.length,
              ) &&
              !source.styles.some((block) => offset >= block.start && offset < block.end) &&
              !source.classes.some((group) =>
                group.some(
                  (token) =>
                    !token.reverseOnly &&
                    offset >= token.at &&
                    offset < token.at + (token.length ?? token.name.length),
                ),
              )
            )
              return undefined;
          }
          styles ??= require("./vue-styles.cjs").createStyles(doc, source, vueSource);
          return styles;
        },
      };
      snapshots.set(doc, state);
    }
    return state;
  }
  async function styleLookup(params, operation) {
    const doc = requireOpened(params.textDocument.uri);
    if (!doc.isVue) return undefined;
    if (/\bdefineProps\s*</.test(doc.text) && /\bimport\b/.test(doc.text)) {
      const styles = require("./vue-styles.cjs");
      const ctx = { workspaceRoot: process.cwd() };
      const source = await vueSource.withImports(doc, ctx, styles.styleReader(ctx));
      return styles.createStyles(doc, source, vueSource).lookup(operation, params.position);
    }
    return snapshot(doc).styles(params.position)?.lookup(operation, params.position);
  }
  connection.onDocumentSymbol(({ textDocument }) => {
    const doc = requireOpened(textDocument.uri);
    if (!doc.isVue) return scriptSymbols(doc, null);
    const state = snapshot(doc);
    return [...scriptSymbols(doc, state.root), ...(state.styles()?.symbols() ?? [])];
  });
  connection.onWorkspaceSymbol(({ query }) => {
    const opened = currentDocument();
    if (!opened || !query.trim()) return [];
    const items = request(
      "navto",
      { file: opened.file, searchValue: query, excludeDtsFiles: true },
      opened.uri,
    );
    return (items ?? [])
      .filter((item) => !item.name.startsWith("__VLS_"))
      .map((item) => ({
        name: item.name,
        kind: symbolKind(item.kind),
        location: { uri: pathToFileURL(item.file).href, range: range(item) },
      }));
  });

  // 只映射原文件文本编辑。拒绝整个不完整建议，范围、越界、重叠和摘要由统一预览入口复核。
  function sourceEdits(groups) {
    const changes = Object.create(null);
    for (const { fileName, textChanges, isNewFile } of groups) {
      const resolved = resolveWithinWorkspaceDir(fileName);
      const local = resolved ? relative(process.cwd(), resolved) : "";
      if (
        isNewFile ||
        !resolved ||
        /\.vue\.|__VLS_|(?:^|[\\/])node_modules[\\/]/i.test(local) ||
        !/\.(vue|[cm]?[jt]sx?)$/i.test(local)
      )
        return null;
      const uri = pathToFileURL(resolved).href;
      for (const edit of textChanges) {
        if (edit.newText.includes("__VLS_")) return null;
        (changes[uri] ??= []).push({ range: range(edit), newText: edit.newText });
      }
    }
    return Object.keys(changes).length ? { changes } : null;
  }
  function renameTarget(params) {
    const cursor = location(params);
    const result = request("rename", cursor, params.textDocument.uri);
    const info = result?.info;
    if (!info?.canRename || info.fileToRename || !info.triggerSpan) return null;
    // TS 在关键字上也可能返回相邻声明。仅允许光标实际落在映射回源码的标识符上。
    const { start, end } = info.triggerSpan;
    if (
      cursor.line !== start.line ||
      start.line !== end.line ||
      cursor.offset < start.offset ||
      cursor.offset >= end.offset
    )
      return null;
    const token = requireOpened(params.textDocument.uri)
      .text.split(/\r\n?|\n/)
      [start.line - 1]?.slice(start.offset - 1, end.offset - 1);
    if (!token || token !== info.displayName || !ts.isIdentifierText(token, ts.ScriptTarget.Latest))
      return null;
    return result;
  }
  connection.onPrepareRename((params) => {
    const target = renameTarget(params);
    return target ? range(target.info.triggerSpan) : null;
  });
  connection.onRenameRequest((params) => {
    const result = renameTarget(params);
    if (!result) return null;
    return sourceEdits(
      result.locs.map(({ file, locs }) => ({
        fileName: file,
        textChanges: locs.map((loc) => ({
          ...loc,
          newText: (loc.prefixText ?? "") + params.newName + (loc.suffixText ?? ""),
        })),
      })),
    );
  });
  connection.onCodeAction(({ textDocument, context }) => {
    const { file } = requireOpened(textDocument.uri);
    const actions = [];
    for (const diagnostic of context.diagnostics) {
      if (!Number.isSafeInteger(diagnostic.code)) continue;
      const { start, end } = diagnostic.range;
      const fixes = request(
        "getCodeFixes",
        {
          file,
          startLine: start.line + 1,
          startOffset: start.character + 1,
          endLine: end.line + 1,
          endOffset: end.character + 1,
          errorCodes: [diagnostic.code],
        },
        textDocument.uri,
      );
      for (const fix of fixes ?? []) {
        if (fix.commands?.length) continue;
        const edit = sourceEdits(fix.changes);
        if (edit) actions.push({ title: fix.description, kind: "quickfix", edit });
      }
    }
    return actions;
  });
  connection.onDefinition(async (params) => {
    const style = await styleLookup(params, "definition");
    if (style != null) return style;
    const resolved = locations(request("definition", location(params), params.textDocument.uri));
    if (resolved?.length) return resolved;
    const doc = requireOpened(params.textDocument.uri);
    return doc.isVue ? componentCandidates(doc, snapshot(doc).root, params.position) : [];
  });
  connection.onTypeDefinition((params) =>
    locations(request("typeDefinition", location(params), params.textDocument.uri)),
  );
  connection.onImplementation((params) =>
    locations(request("implementation", location(params), params.textDocument.uri)),
  );
  // 根因：此前忽略 LSP `context.includeDeclaration: false`，始终把声明位置一并返回。
  // 修复依据：依据 tsserver `isDefinition` 标记及样式定义位置精确过滤声明项。
  connection.onReferences(async (params) => {
    const includeDeclaration = params?.context?.includeDeclaration !== false;
    const styleRefs = await styleLookup(params, "references");
    if (styleRefs != null) {
      if (includeDeclaration) return styleRefs;
      const styleDefs = await styleLookup(params, "definition");
      const defList = Array.isArray(styleDefs) ? styleDefs : styleDefs ? [styleDefs] : [];
      const keyOf = (loc) => `${loc.uri}:${loc.range?.start?.line}:${loc.range?.start?.character}`;
      const defKeys = new Set(defList.map(keyOf));
      return styleRefs.filter((ref) => !defKeys.has(keyOf(ref)));
    }
    const refs = request("references", location(params), params.textDocument.uri)?.refs ?? [];
    return locations(includeDeclaration ? refs : refs.filter((item) => !item.isDefinition));
  });
  connection.onHover(async (params) => {
    const embedded = await styleLookup(params, "hover");
    if (embedded !== undefined) return embedded;
    const cmd = requireOpened(params.textDocument.uri).isVue ? "_vue:quickinfo" : "quickinfo";
    const info = request(cmd, location(params), params.textDocument.uri);
    if (!info) return null;
    const value = [info.displayString, info.documentation].filter(Boolean).join("\n");
    return { contents: { kind: "plaintext", value }, range: range(info) };
  });
  connection.onRequest("textDocument/prepareCallHierarchy", (params) => {
    const raw = request("prepareCallHierarchy", location(params), params.textDocument.uri);
    const list = !raw ? [] : Array.isArray(raw) ? raw : [raw];
    return list.map(toCallItem).filter(Boolean);
  });
  const callEdges =
    (command, field) =>
    ({ item }) =>
      (request(command, callLocation(item), item?.uri) ?? [])
        .map((entry) => {
          const node = toCallItem(entry[field]);
          return node ? { [field]: node, fromRanges: (entry.fromSpans ?? []).map(range) } : null;
        })
        .filter(Boolean);
  connection.onRequest(
    "callHierarchy/incomingCalls",
    callEdges("provideCallHierarchyIncomingCalls", "from"),
  );
  connection.onRequest(
    "callHierarchy/outgoingCalls",
    callEdges("provideCallHierarchyOutgoingCalls", "to"),
  );
  connection.onRequest("textDocument/diagnostic", (params) => {
    const current = requireOpened(params.textDocument.uri);
    const items = [];
    for (const phase of DIAGNOSTIC_PHASES) {
      const entries =
        request(phase, { file: current.file, includeLinePosition: true }, current.uri) ?? [];
      for (const entry of entries) {
        if (!entry?.startLocation || !entry?.endLocation) continue;
        const message = entry.message ?? entry.text;
        if (typeof message !== "string" || !message) continue;
        items.push({
          range: { start: position(entry.startLocation), end: position(entry.endLocation) },
          severity: SEVERITY[entry.category] ?? 1,
          code: entry.code,
          source: current.isVue ? "vue" : "ts",
          message,
        });
      }
    }
    if (current.isVue) {
      for (const issue of snapshot(current).styles()?.diagnostics() ?? []) items.push(issue);
    }
    return { kind: "full", items };
  });
};
