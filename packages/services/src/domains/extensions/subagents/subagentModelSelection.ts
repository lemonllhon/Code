import { modelSelectionSchema, type ModelSelection } from "@lcode/shared";

export function normalizeSubagentModelSelection(
  selection: ModelSelection | undefined,
): ModelSelection | undefined {
  if (!selection) return undefined;
  // 手工复制思考档位会丢掉已配置的 speed；完整选择由同一 schema 校验，不在存储层补默认。
  return modelSelectionSchema.parse(selection);
}
