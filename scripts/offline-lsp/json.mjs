import { service } from "./catalog.mjs";
import { TextDocument } from "vscode-languageserver-textdocument";

function parse(doc) {
  const jsonc = /(?:\.jsonc|\/(?:tsconfig[^/]*|jsconfig)\.json)$/i.test(doc.uri);
  const file = TextDocument.create(doc.uri, jsonc ? "jsonc" : "json", doc.version, doc.text);
  return { file, tree: service.parseJSONDocument(file), jsonc };
}
export default {
  diagnostics(doc) {
    const { file, tree, jsonc } = parse(doc);
    const severity = jsonc ? "ignore" : "error";
    return service.doValidation(file, tree, { comments: severity, trailingCommas: severity });
  },
  documentSymbols(doc) {
    const { file, tree } = parse(doc);
    return service.findDocumentSymbols2(file, tree);
  },
  hover(doc, pos) {
    const { file, tree } = parse(doc);
    return service.doHover(file, pos, tree);
  },
  async completion(doc, pos) {
    const { file, tree } = parse(doc);
    // 键名建议默认含编辑器占位符。AI 只请求只读键名，去掉插入片段后再交给成员过滤器。
    const { items, isIncomplete } = await service.doComplete(file, pos, tree);
    // 完整清单的字段数超过 AI 首屏预算，常用入口优先，仍保留全部字段供前缀检索。
    const common = new Set([
      "name",
      "version",
      "scripts",
      "dependencies",
      "devDependencies",
      "compilerOptions",
      "include",
      "exclude",
      "strict",
      "target",
      "module",
      "paths",
    ]);
    items.sort((a, b) => Number(common.has(b.label)) - Number(common.has(a.label)));
    return {
      isIncomplete,
      items: items.filter((item) => item.kind === 10).map(({ label, kind }) => ({ label, kind })),
    };
  },
};
