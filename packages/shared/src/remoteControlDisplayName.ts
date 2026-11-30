import { z } from "zod";

export const REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH = 64;

/** Worker 对名称和 UA 清洗，桌面在处理控制帧时再次校验控制字符。 */
export function assertNoControlCharacters(value: string): boolean {
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint <= 0x1f || codePoint === 0x7f) {
      return false;
    }
  }
  return true;
}

export const remoteControlDisplayNameSchema = z
  .string()
  .min(1)
  .max(REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH)
  .refine(assertNoControlCharacters, "must not contain control characters");
