import {
  getCSSLanguageService,
  getLESSLanguageService,
  getSCSSLanguageService,
} from "vscode-css-languageservice";
import { TextDocument } from "vscode-languageserver-textdocument";
import { readRelative } from "./relative.mjs";

const services = {
  css: getCSSLanguageService(),
  scss: getSCSSLanguageService(),
  less: getLESSLanguageService(),
};
export function parse(doc) {
  const language = /\.(scss|less)$/i.exec(doc.uri)?.[1].toLowerCase() ?? "css";
  const file = TextDocument.create(doc.uri, language, doc.version, doc.text);
  const service = services[language];
  return { service, file, tree: service.parseStylesheet(file) };
}
export default {
  async diagnostics(doc, ctx) {
    const { file, tree, service } = parse(doc);
    const issues = service.doValidation(file, tree);
    const links = service.findDocumentLinks(file, tree, { resolveReference: (ref) => ref });
    for (const { target, range } of links.slice(0, 24)) {
      if (
        target &&
        /^\.\.?\x2f[^?#]+\.(?:css|less|scss)$/i.test(target) &&
        !(await readRelative(doc, ctx, target))
      ) {
        issues.push({
          source: file.languageId,
          severity: 2,
          message: "Cannot resolve local stylesheet: " + target,
          range,
        });
      }
    }
    return issues;
  },
  documentSymbols(doc) {
    const { file, tree, service } = parse(doc);
    return service.findDocumentSymbols2(file, tree);
  },
  hover(doc, pos) {
    const { file, tree, service } = parse(doc);
    return service.doHover(file, pos, tree);
  },
  completion(doc, pos) {
    const { file, tree, service } = parse(doc);
    return service.doComplete(file, pos, tree);
  },
  references(doc, pos) {
    const { file, tree, service } = parse(doc);
    return service.findReferences(file, pos, tree);
  },
  definition(doc, pos) {
    const { file, tree, service } = parse(doc);
    return service.findDefinition(file, pos, tree);
  },
};
