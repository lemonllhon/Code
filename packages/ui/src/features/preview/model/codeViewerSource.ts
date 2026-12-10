import type { CodeViewerSource } from "./codeViewer.js";
import { decodeFilePathUriEscapes, getPathLeaf } from "@/shared/lib/path.js";

export function normalizeCodeViewerSource(source: CodeViewerSource): CodeViewerSource {
  // 会话链接在 Markdown 路径解析时已解码。预览前再解码会改变含字面量 % 的路径。
  if (source.type === "file" && source.sessionFileLink) return source;
  const decodedTitle = decodeFilePathUriEscapes(source.title);

  if (!("path" in source) || !source.path) {
    return decodedTitle === source.title ? source : { ...source, title: decodedTitle };
  }

  const decodedPath = decodeFilePathUriEscapes(source.path);
  const sourceLeaf = getPathLeaf(source.path);
  const decodedLeaf = getPathLeaf(decodedPath);
  const title =
    source.title === sourceLeaf || source.title.trim().length === 0 ? decodedLeaf : decodedTitle;

  if (decodedPath === source.path && title === source.title) {
    return source;
  }

  return {
    ...source,
    title,
    path: decodedPath,
  };
}
