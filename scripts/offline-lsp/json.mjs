import { getLanguageService } from "vscode-json-languageservice";
import { TextDocument } from "vscode-languageserver-textdocument";

const stringMap = { type: "object", additionalProperties: { type: "string" } };
const service = getLanguageService({});
service.configure({
  schemas: [
    {
      uri: "lcode://schemas/package-v1",
      fileMatch: ["package.json"],
      schema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Package name" },
          version: { type: "string", description: "Package version" },
          scripts: { ...stringMap, description: "Commands available through npm run." },
          dependencies: { ...stringMap, description: "Runtime dependencies." },
          devDependencies: { ...stringMap, description: "Development dependencies." },
          private: { type: "boolean" },
          main: { type: "string" },
          type: { enum: ["module", "commonjs"] },
        },
      },
    },
    {
      uri: "lcode://schemas/tsconfig-v1",
      fileMatch: ["tsconfig*.json", "jsconfig.json"],
      schema: {
        type: "object",
        properties: {
          compilerOptions: {
            type: "object",
            description: "Compiler options",
            properties: {
              strict: { type: "boolean", description: "Enable strict type checks." },
              noEmit: { type: "boolean" },
              target: { type: "string" },
              module: { type: "string" },
              allowJs: { type: "boolean" },
              outDir: { type: "string" },
            },
          },
          include: { type: "array", items: { type: "string" } },
          exclude: { type: "array", items: { type: "string" } },
        },
      },
    },
  ],
});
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
    return {
      isIncomplete,
      items: items.filter((item) => item.kind === 10).map(({ label, kind }) => ({ label, kind })),
    };
  },
};
