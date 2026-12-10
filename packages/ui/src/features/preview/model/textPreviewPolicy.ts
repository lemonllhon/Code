export const FILE_VIEWER_MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES = 512 * 1024;

export function shouldEnablePreviewSyntaxHighlighting(slice: {
  bytesRead: number;
  truncated: boolean;
}): boolean {
  return !slice.truncated && slice.bytesRead <= FILE_VIEWER_SYNTAX_HIGHLIGHT_MAX_BYTES;
}

export function formatPreviewByteSize(bytes: number, locale: string): string {
  const safeBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safeBytes >= 1024 * 1024) {
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(safeBytes / 1024 / 1024)} MB`;
  }
  if (safeBytes >= 1024) {
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(safeBytes / 1024)} KB`;
  }
  return `${new Intl.NumberFormat(locale).format(safeBytes)} B`;
}
