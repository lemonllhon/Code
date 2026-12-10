import type { CuaPermissionKind, Locale } from "@lcode/shared";

interface CuaPermissionPanelMessages {
  documentTitle: string;
  dismiss: string;
  dragTitle: string;
  hintPrefix: string;
  permissionLabel: string;
  hintSuffix: string;
  completion: string;
}

const MESSAGES: Record<
  Locale,
  Omit<CuaPermissionPanelMessages, "permissionLabel"> & Record<CuaPermissionKind, string>
> = {
  "zh-CN": {
    documentTitle: "LCode Computer Use 权限",
    dismiss: "收起引导",
    dragTitle: "拖动我到上面的权限列表",
    hintPrefix: "把左边的图标拖进上方的",
    hintSuffix: "列表",
    completion: "按照系统提示确认后，返回 LCode。",
    accessibility: "辅助功能",
    screen_recording: "屏幕录制",
  },
  "en-US": {
    documentTitle: "LCode Computer Use Permissions",
    dismiss: "Hide guide",
    dragTitle: "Drag me to the permission list above",
    hintPrefix: "Drag the icon on the left into the ",
    hintSuffix: " list above",
    completion: "Review the system prompt, then return to LCode.",
    accessibility: "Accessibility",
    screen_recording: "Screen Recording",
  },
};

export function resolveCuaPermissionPanelMessages(
  locale: Locale,
  permission: CuaPermissionKind,
): CuaPermissionPanelMessages {
  const messages = MESSAGES[locale];
  return {
    documentTitle: messages.documentTitle,
    dismiss: messages.dismiss,
    dragTitle: messages.dragTitle,
    hintPrefix: messages.hintPrefix,
    permissionLabel: messages[permission],
    hintSuffix: messages.hintSuffix,
    completion: messages.completion,
  };
}

export const CUA_APP_PICKER_MESSAGES = {
  "zh-CN": {
    hint: "在「System & App Protection Override」点「＋」添加左侧应用。",
    completion: "在文件选择器按 ⇧⌘G，粘贴路径。",
    copy: "复制应用路径",
    copied: "已复制路径",
    retry: "重新复制路径",
  },
  "en-US": {
    hint: "Click + in System & App Protection Override to add this app.",
    completion: "In the picker, press ⇧⌘G and paste the path.",
    copy: "Copy app path",
    copied: "Path copied",
    retry: "Try copying again",
  },
} satisfies Record<Locale, Record<"hint" | "completion" | "copy" | "copied" | "retry", string>>;
