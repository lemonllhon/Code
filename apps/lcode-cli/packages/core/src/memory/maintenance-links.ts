import { marked } from "marked";

/** 保留重复项供盘点。图片可阻止源退役，但不能充当导航入口。 */
export function parseMaintenanceLinks(content: string, includeImages = false): string[] {
  const links: string[] = [];
  marked.walkTokens(marked.lexer(content), (token) => {
    if (token.type !== "link" && !(includeImages && token.type === "image")) return;
    const href = token.href.split(/[?#]/u)[0];
    if (href && !/^https?:\/\//iu.test(href)) {
      const fileName = decodeURIComponent(href).replace(/^\.\//u, "");
      if (includeImages || token.text.trim()) links.push(fileName);
    }
  });
  return links;
}

/** 退役时连未使用的引用定义也要保护；不解析代码示例，不访问任何链接地址。 */
export function localMemoryReferences(content: string): string[] {
  const references: string[] = [];
  marked.walkTokens(marked.lexer(content), (token) => {
    if (token.type !== "link" && token.type !== "image" && token.type !== "def") return;
    const href = token.href.split(/[?#]/u)[0];
    if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(href)) return;
    references.push(decodeURIComponent(href).replaceAll("\\", "/"));
  });
  return references;
}
