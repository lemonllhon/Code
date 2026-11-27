/** 目录没有速度参数时，仅在菜单中展示模型默认，执行 ModelSelection 继续省略 speed。 */
export const MODEL_DEFAULT_SPEED = "__model_default_speed__";
const DEFAULT_DISPLAY_SPEEDS = [MODEL_DEFAULT_SPEED] as const;

export function displayModelSpeeds(values: readonly string[]): readonly string[] {
  return values.length ? values : DEFAULT_DISPLAY_SPEEDS;
}

export function modelSpeedLabelId(value: string): string | undefined {
  switch (value) {
    case MODEL_DEFAULT_SPEED:
      return "chat.toolbar.speed.modelDefault";
    case "standard":
    case "default":
    case "on_demand":
      return "chat.toolbar.speed.standard";
    case "fast":
    case "priority":
      return "chat.toolbar.speed.fast";
    default:
      return undefined;
  }
}
