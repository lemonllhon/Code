/** 旧目录没有速度参数时仍显示默认档，提交的 ModelSelection 省略 speed。 */
export const MODEL_DEFAULT_SPEED = "__model_default_speed__";
const DEFAULT_DISPLAY_SPEEDS = [MODEL_DEFAULT_SPEED] as const;

export function displayModelSpeeds(values: readonly string[]): readonly string[] {
  return values.length ? values : DEFAULT_DISPLAY_SPEEDS;
}

export function modelSpeedLabelId(value: string): string | undefined {
  switch (value) {
    case MODEL_DEFAULT_SPEED:
    case "default":
      return "chat.toolbar.speed.modelDefault";
    case "standard":
    case "on_demand":
      return "chat.toolbar.speed.standard";
    case "fast":
    case "priority":
      return "chat.toolbar.speed.fast";
    case "ultrafast":
      return "chat.toolbar.speed.ultrafast";
    case "flex":
      return "chat.toolbar.speed.flex";
    default:
      return undefined;
  }
}
