import { lazy, Suspense, type ComponentProps } from "react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

// Root 两个设置入口与意图预加载共用模块；没有打开意图时不解析设置面板。
const loadSettingsPage = () =>
  import("@/features/settings/shell/SettingsPage.js").then((module) => ({
    default: module.SettingsPage,
  }));
const SettingsPage = lazy(loadSettingsPage);

export function preloadSettingsPage() {
  // 鼠标移入和键盘聚焦提前加载同一模块；预加载失败由实际打开时的错误边界处理。
  void loadSettingsPage().catch(() => {});
}

export function LazySettingsPage(props: ComponentProps<typeof SettingsPage>) {
  const { intl } = useLCodeIntl();
  return (
    <Suspense
      fallback={
        <div
          // 工作区隐藏后，透明占位会露出原生 Acrylic/vibrancy，造成设置打开前的模糊闪屏。
          className="flex h-full items-center justify-center bg-background text-ui-base text-foreground-subtle"
          role="status"
          aria-busy="true"
        >
          {intl.formatMessage({ id: "common.loading" })}
        </div>
      }
    >
      <SettingsPage {...props} />
    </Suspense>
  );
}
