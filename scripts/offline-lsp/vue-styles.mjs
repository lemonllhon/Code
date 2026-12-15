export { styleReader };
export { readRelative } from "./relative.mjs";
export { invalidateConsumers } from "./style-links.mjs";
import {
  styleReader,
  classSelectors,
  consumers,
  externalStyles,
  dependencies,
  definitions,
} from "./style-links.mjs";
import { TextDocument } from "vscode-languageserver-textdocument";
import { parse } from "./css.mjs";

function stylesheet(doc, source, block) {
  const { service, file, tree } = parse({
    uri: doc.uri + "." + block.language,
    version: doc.version,
    text: block.text,
  });
  const position = (offset) => source.positionAt(block.start + offset);
  const map = (range) => ({
    start: position(file.offsetAt(range.start)),
    end: position(file.offsetAt(range.end)),
  });
  const location = (range) => ({ uri: doc.uri, range: map(range) });
  const selectors = classSelectors(tree, block);
  return {
    block,
    selectors,
    symbols() {
      return service.findDocumentSymbols(file, tree).map(({ name, kind, location: loc }) => ({
        name,
        kind,
        location: location(loc.range),
      }));
    },
    diagnostics() {
      return service
        .doValidation(file, tree)
        .filter(
          (item) =>
            !(
              item.code === "unknownAtRules" &&
              /^@(apply|theme|tailwind|utility|custom-variant|variant|reference|source|plugin|config)\b/.test(
                file.getText(item.range),
              )
            ),
        )
        .map((item) => ({ ...item, range: map(item.range) }));
    },
    lookup(operation, offset) {
      const cursor = file.positionAt(offset - block.start);
      if (operation === "references") {
        return service.findReferences(file, cursor, tree).map((loc) => location(loc.range));
      }
      if (operation === "definition") {
        const target = service.findDefinition(file, cursor, tree);
        return target ? [location(target.range)] : [];
      }
      const info = service.doHover(file, cursor, tree);
      if (!info) return null;
      return { ...info, ...(info.range ? { range: map(info.range) } : {}) };
    },
  };
}

export function createStyles(doc, sfc, vueSource) {
  const source = TextDocument.create(doc.uri, "vue", doc.version, doc.text);
  const sheets = sfc.styles.map((block) => stylesheet(doc, source, block));
  const selectors = sheets.flatMap((sheet) => sheet.selectors);
  const tokens = [...sfc.classes.flat(), ...selectors];
  const imports = dependencies(sfc);
  const ctx = { workspaceRoot: process.cwd() };
  async function classLookup(operation, matches) {
    const token = matches[0];
    const names = new Set(matches.map((item) => item.name));
    const same = (item) => names.has(item.name) && item.module === token.module;
    const local = selectors.filter(same);
    const read = styleReader(ctx);
    const blocks = await externalStyles(
      doc,
      ctx,
      imports.filter((link) => link.module === token.module),
      read,
    );
    const external = blocks.flatMap((block) => definitions(block, names));
    if (!local.length && !external.length) return operation === "hover" ? null : [];
    if (operation === "hover") {
      const lines = local.map(
        (item) =>
          "." +
          item.name +
          " · " +
          item.block.language +
          (item.block.scoped ? " scoped" : "") +
          " · L" +
          (range(item).start.line + 1),
      );
      for (const loc of external)
        lines.push(
          "." + loc.name + " · " + loc.uri.split("/").at(-1) + " · L" + (loc.range.start.line + 1),
        );
      if (token.conditional) lines.unshift("Conditional class candidate");
      return { contents: { kind: "plaintext", value: lines.join("\n") }, range: range(token) };
    }
    const resolved = new Set([...local, ...external].map((item) => item.name));
    const hits =
      operation === "definition"
        ? local
        : tokens.filter((item) => same(item) && resolved.has(item.name));
    const locations = hits.map((item) => ({ uri: doc.uri, range: range(item) }));
    if (operation === "references" && external.length) {
      const targets = new Map();
      for (const { uri, name } of external) {
        if (!targets.has(uri)) targets.set(uri, new Set());
        targets.get(uri).add(name);
      }
      locations.push(...(await consumers(doc, ctx, targets, vueSource, read)));
    }
    return [...locations, ...external.map(({ uri, range }) => ({ uri, range }))];
  }
  function range(token) {
    return {
      start: source.positionAt(token.at),
      end: source.positionAt(token.at + (token.length ?? token.name.length)),
    };
  }
  return {
    symbols: () => sheets.flatMap((sheet) => sheet.symbols()),
    diagnostics: () => sheets.flatMap((sheet) => sheet.diagnostics()),
    lookup(operation, position) {
      const offset = source.offsetAt(position);
      const matches = tokens.filter(
        (item) =>
          !item.reverseOnly &&
          item.at - Number(Boolean(item.block)) <= offset &&
          offset < item.at + (item.length ?? item.name.length),
      );
      if (matches.length) return classLookup(operation, matches);
      const imported = imports.find(
        (link) => link.at <= offset && offset < link.at + link.path.length,
      );
      if (imported && operation === "definition") {
        return externalStyles(doc, ctx, [imported]).then(([target]) => {
          const start = { line: 0, character: 0 };
          return target ? [{ uri: target.uri, range: { start, end: start } }] : [];
        });
      }
      const sheet = sheets.find(({ block }) => block.start <= offset && offset < block.end);
      if (!sheet) return undefined;
      // Vue 在 CSS v-bind() 中嵌入脚本表达式，交给 Volar 保留变量语义。
      if (/\bv-bind\([^)]*$/.test(sheet.block.text.slice(0, offset - sheet.block.start)))
        return undefined;
      return sheet.lookup(operation, offset);
    },
  };
}
