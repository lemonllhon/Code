import { NodeType } from "vscode-css-languageservice/lib/esm/parser/cssNodes.js";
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
  const selectors = [];
  if (!block.module) {
    tree.accept((node) => {
      if (node.type === NodeType.ClassSelector && /^\.[\p{L}\p{N}_-]+$/u.test(node.getText())) {
        selectors.push({ name: node.getText().slice(1), at: block.start + node.offset + 1, block });
      }
      return true;
    });
  }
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

export function createStyles(doc, sfc) {
  const source = TextDocument.create(doc.uri, "vue", doc.version, doc.text);
  const sheets = sfc.styles.map((block) => stylesheet(doc, source, block));
  const selectors = sheets.flatMap((sheet) => sheet.selectors);
  const tokens = [...sfc.classes.flat(), ...selectors];
  function range(token) {
    return {
      start: source.positionAt(token.at),
      end: source.positionAt(token.at + token.name.length),
    };
  }
  return {
    symbols: () => sheets.flatMap((sheet) => sheet.symbols()),
    diagnostics: () => sheets.flatMap((sheet) => sheet.diagnostics()),
    lookup(operation, position) {
      const offset = source.offsetAt(position);
      const token = tokens.find(
        (item) =>
          item.at - Number(Boolean(item.block)) <= offset && offset < item.at + item.name.length,
      );
      if (token) {
        const definitions = selectors.filter((item) => item.name === token.name);
        if (definitions.length) {
          if (operation === "hover") {
            const lines = definitions.map(
              (item) =>
                "." +
                item.name +
                " · " +
                item.block.language +
                (item.block.scoped ? " scoped" : "") +
                " · L" +
                (range(item).start.line + 1),
            );
            return {
              contents: { kind: "plaintext", value: lines.join("\n") },
              range: range(token),
            };
          }
          const hits =
            operation === "definition"
              ? definitions
              : tokens.filter((item) => item.name === token.name);
          return hits.map((item) => ({ uri: doc.uri, range: range(item) }));
        }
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
