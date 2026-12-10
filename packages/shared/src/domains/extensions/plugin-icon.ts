export const PLUGIN_ICON_MAX_BYTES = 128 * 1024;

const MAX_BASE64_LENGTH = Math.ceil(PLUGIN_ICON_MAX_BYTES / 3) * 4;
const PNG_PREFIX = "data:image/png;base64,";
const SVG_PREFIX = "data:image/svg+xml;base64,";

/** 仅用于图片上下文。限制媒介类型、编码和大小，避免接受任意 data URL。 */
export function isPluginIconDataUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const prefix = value.startsWith(PNG_PREFIX)
    ? PNG_PREFIX
    : value.startsWith(SVG_PREFIX)
      ? SVG_PREFIX
      : undefined;
  if (!prefix) return false;
  const payloadLength = value.length - prefix.length;
  if (!payloadLength || payloadLength > MAX_BASE64_LENGTH || payloadLength % 4 !== 0) {
    return false;
  }
  const payload = value.slice(prefix.length);
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return (
    (payloadLength / 4) * 3 - padding <= PLUGIN_ICON_MAX_BYTES &&
    /^[A-Za-z0-9+/]+={0,2}$/u.test(payload) &&
    !/\s/u.test(payload)
  );
}
