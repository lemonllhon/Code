import { TID_AUTOMATIONS_PAGE_TAB, testId } from "@lcode/shared";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

/** 自动化页的两个顶级标签。 */
export type AutomationsPageTab = "automation" | "workflow";

const AUTOMATIONS_PAGE_TABS: readonly AutomationsPageTab[] = ["automation", "workflow"];

/**
 * 自动化页的标题。动态工作流灰度未命中时
 * 页面只有「自动化」一件事，标题就退回引入「工作流」标签之前的那个平铺 h1——不留一个只有
 * 一项的 tablist，也不把方向键切换留在原地。
 */
export function AutomationsPageTitle({
  workflowTabEnabled,
  value,
  onValueChange,
}: {
  workflowTabEnabled: boolean;
  value: AutomationsPageTab;
  onValueChange: (tab: AutomationsPageTab) => void;
}) {
  const { intl } = useLCodeIntl();
  if (!workflowTabEnabled) {
    // 字号与切换态同源：界面标题字号，切换在不在场不该改变标题的视觉层级。
    return (
      <h1 className="text-ui-xl font-medium leading-tight tracking-[0.114px] text-foreground">
        {intl.formatMessage({ id: "settings.automations.title" })}
      </h1>
    );
  }
  return <AutomationsPageTitleSwitch value={value} onValueChange={onValueChange} />;
}

/**
 * 页标题本身就是切换：「自动化 / 工作流」两个标题词并排，未选中的用次级色。
 * 不在标题下再长一排标签——定时任务 / 闲时任务的胶囊行留在「自动化」内部，两级各用一种视觉。
 * 字号沿用 AutomationsSection 原 h1 的标题层级。
 */
function AutomationsPageTitleSwitch({
  value,
  onValueChange,
}: {
  value: AutomationsPageTab;
  onValueChange: (tab: AutomationsPageTab) => void;
}) {
  const { intl } = useLCodeIntl();

  return (
    <Tabs value={value} onValueChange={(next) => onValueChange(next as AutomationsPageTab)}>
      <TabsList
        variant="line"
        aria-label={intl.formatMessage({ id: "automations.pageTab.ariaLabel" })}
        className="min-h-0 items-baseline gap-5 bg-transparent p-0"
      >
        {AUTOMATIONS_PAGE_TABS.map((tab) => (
          <TabsTrigger
            key={tab}
            value={tab}
            data-testid={testId(TID_AUTOMATIONS_PAGE_TAB, tab)}
            className="min-h-0 flex-none rounded-md border-0 px-0 py-0 text-ui-xl font-medium leading-tight tracking-[0.114px] text-foreground-subtle after:hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused focus-visible:outline-none data-active:bg-transparent data-active:text-foreground"
          >
            {intl.formatMessage({ id: `automations.pageTab.${tab}` })}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
