/** 全局主题选项的中英文文案，供设置、侧栏与引导入口共用。 */
const themeModeLabels: Record<string, [string, string]> = {
  "settings.themeMode": ["界面主题", "App theme"],
  "settings.themeModeDescription": [
    "选择界面主题或跟随系统主题。",
    "Choose an app theme or follow the system theme.",
  ],
  "settings.themeMode.zai-light": ["草木灰", "Botanical Gray"],
  "settings.themeMode.zai-dark": ["暗夜黑", "Night Black"],
  "settings.themeMode.sepia-light": ["落晖黄", "Sunset Yellow"],
  "settings.themeMode.midnight-blue": ["天空蓝", "Sky Blue"],
  "settings.themeMode.forest-dark": ["远山绿", "Mountain Green"],
  "settings.themeMode.inkpurple": ["烟墨紫", "Ink Purple"],
  "settings.themeMode.cinnabar": ["朱砂红", "Cinnabar Red"],
  "settings.themeMode.kraft": ["素笺褐", "Kraft Parchment"],
  "settings.themeMode.system": ["系统", "System"],
  "sidebar.settings.theme.zai-light": ["草木灰", "Botanical Gray"],
  "sidebar.settings.theme.zai-dark": ["暗夜黑", "Night Black"],
  "sidebar.settings.theme.sepia-light": ["落晖黄", "Sunset Yellow"],
  "sidebar.settings.theme.midnight-blue": ["天空蓝", "Sky Blue"],
  "sidebar.settings.theme.forest-dark": ["远山绿", "Mountain Green"],
  "sidebar.settings.theme.inkpurple": ["烟墨紫", "Ink Purple"],
  "sidebar.settings.theme.cinnabar": ["朱砂红", "Cinnabar Red"],
  "sidebar.settings.theme.kraft": ["素笺褐", "Kraft Parchment"],
};

export const themeModesZhCN: Record<string, string> = Object.fromEntries(
  Object.entries(themeModeLabels).map(([key, values]) => [key, values[0]]),
);

export const themeModesEnUS: Record<string, string> = Object.fromEntries(
  Object.entries(themeModeLabels).map(([key, values]) => [key, values[1]]),
);
