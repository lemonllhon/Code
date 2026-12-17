import { z } from "zod";

export const COMPOSER_PREDICTION_QUERY_SOURCE = "composer_prediction";
// 原因：预测复用当前会话主模型，重型/内置思考模型实测正常耗时常达 15~19s，20s 上限导致频繁在收尾前超时取消；
// 修复依据：放宽至 30s（协议层已设 timeoutAffectsRuntimeHealth=false，用户输入或切会话仍由 AbortSignal 毫秒级取消）。
export const COMPOSER_PREDICTION_TIMEOUT_MS = 30_000;
export const COMPOSER_PREDICTION_MAX_CHARACTERS = 240;
export const composerPredictionRequestSchema = z
  .object({
    sessionId: z.string().min(1).max(256),
    boundaryMessageId: z.string().min(1).max(256),
    trigger: z.enum(["auto", "manual"]).optional(),
  })
  .strict();
export type ComposerPredictionRequest = z.infer<typeof composerPredictionRequestSchema>;
export function isComposerPredictionText(text: unknown): text is string {
  return (
    typeof text === "string" &&
    text.length <= COMPOSER_PREDICTION_MAX_CHARACTERS &&
    Array.from(text).every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029;
    })
  );
}
export const composerPredictionResponseSchema = z
  .object({
    suggestion: z.string().max(COMPOSER_PREDICTION_MAX_CHARACTERS).refine(isComposerPredictionText),
  })
  .strict();
