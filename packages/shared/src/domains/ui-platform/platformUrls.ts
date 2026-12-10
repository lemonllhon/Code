export const LOCAL_MEDIA_PREVIEW_SCHEME = "lcode-media";

/** URL 交给系统默认浏览器前共用此边界，本地文件由独立的显式文件操作处理。 */
export function isSystemBrowserUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function buildLocalMediaPreviewUrl(path: string): string {
  const url = new URL(`${LOCAL_MEDIA_PREVIEW_SCHEME}://local/preview`);
  url.searchParams.set("path", path);
  return url.toString();
}
