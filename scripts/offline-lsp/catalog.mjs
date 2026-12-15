import { gunzipSync } from "node:zlib";
import { getLanguageService } from "vscode-json-languageservice";
import data from "./schemas/catalog.gz";

const base = "https://www.schemastore.org/";
let catalog;
const mappings = {
  "package.json": ["package.json"],
  "tsconfig.json": ["tsconfig*.json"],
  "jsconfig.json": ["jsconfig.json"],
  "cargo.json": ["Cargo.toml"],
  "pyproject.json": ["pyproject.toml"],
};
export const service = getLanguageService({
  workspaceContext: { resolveRelativePath: (ref, resource) => new URL(ref, resource).href },
  async schemaRequestService(uri) {
    // URI 仅用作随包目录的键，未收录的引用禁止回退到网络或本地文件。
    const match = /^https?:\/\/(?:www\.|json\.)?schemastore\.org\/([\w.-]+)$/.exec(uri);
    if (match) {
      // Node 24 部分版本没有 Uint8Array.fromBase64，按需用 Buffer 解码随包数据。
      catalog ??= JSON.parse(gunzipSync(Buffer.from(data, "base64")).toString("utf8"));
      const name = match[1].endsWith(".json") ? match[1] : match[1] + ".json";
      if (Object.hasOwn(catalog, name)) return catalog[name];
    }
    throw new Error("Schema unavailable in offline catalog");
  },
});
service.configure({
  schemas: Object.entries(mappings).map(([name, fileMatch]) => ({ uri: base + name, fileMatch })),
});
