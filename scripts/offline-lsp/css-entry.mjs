import css, { parse } from "./css.mjs";
import vueSource from "../vue-lsp/vue-source.cjs";
import {
  invalidateConsumers,
  classSelectors,
  consumers,
  externalStyles,
  dependencies,
} from "./style-links.mjs";

export default {
  ...css,
  onWatchedFilesChanged: invalidateConsumers,
  async references(doc, pos, ctx) {
    const local = css.references(doc, pos);
    const { file, tree } = parse(doc);
    const at = file.offsetAt(pos);
    const token = classSelectors(tree, { start: 0 }).find(
      (t) => t.at - 1 <= at && at < t.at + t.name.length,
    );
    if (!token) return local;
    const usages = await consumers(
      doc,
      ctx,
      new Map([[doc.uri, new Set([token.name])]]),
      vueSource,
    );
    return [...local, ...usages];
  },
  async definition(doc, pos, ctx) {
    const { file } = parse(doc);
    const at = file.offsetAt(pos);
    const link = dependencies({ imports: [], styles: [{ start: 0, text: doc.text }] }).find(
      (item) => item.at <= at && at < item.at + item.path.length,
    );
    if (!link) return css.definition(doc, pos);
    const [target] = await externalStyles(doc, ctx, [link]);
    const start = { line: 0, character: 0 };
    return target ? { uri: target.uri, range: { start, end: start } } : null;
  },
};
