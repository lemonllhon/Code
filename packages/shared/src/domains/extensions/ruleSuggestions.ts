import { z } from "zod";

export const ruleSuggestionScopeSchema = z.strictObject({
  directory: z.string().min(1).max(32768),
  workspaceIdentity: z.string().max(32768).optional(),
  deviceId: z.string().max(200).optional(),
  projectId: z.string().max(200).optional(),
});
export type RuleSuggestionScope = z.infer<typeof ruleSuggestionScopeSchema>;
export const ruleSuggestionActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("enable"), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("dismiss"), id: z.string().length(64) }),
  z.strictObject({ type: z.literal("clear") }),
]);
export type RuleSuggestionAction = z.infer<typeof ruleSuggestionActionSchema>;
export interface RuleSuggestionView {
  enabled: boolean;
  pending: { id: string; text: string; count: number }[];
}
/** 保守识别用户对做法的直接纠正。歧义、引用、临时例外和敏感内容不进入持久化。 */
export function directoryCorrection(text: string): string | undefined {
  const line = text.trim();
  if (
    line.length < 5 ||
    line.length > 360 ||
    /[\r\n?？<>`“”「」]|(?:这次|本次|本轮|例如|示例|比如|临时|密钥|口令|密码|token|password|secret|api.key|this time|example|for now|https?:|:\/\/)/iu.test(
      line,
    )
  )
    return;
  if (
    !/^(?:纠正(?:一下)?[：:,， ]+|正确做法(?:是|[：:])|请改用|应该(?:使用|改用)|please use |correction[ :]+|use .+ instead of )/iu.test(
      line,
    )
  )
    return;
  return line;
}
