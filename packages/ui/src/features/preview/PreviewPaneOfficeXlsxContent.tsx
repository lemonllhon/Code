import { useCallback, useEffect, useRef } from "react";
import { XlsxViewer, setWasmSource, type XlsxViewerController } from "@extend-ai/react-xlsx";
import xlsxWasmUrl from "@extend-ai/react-xlsx/duke_sheets_wasm_bg.wasm?url";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { installDocumentLinkSafety } from "@/features/preview/model/officeFilePreview.js";
import { logger } from "@/shared/lib/logger.js";

setWasmSource(xlsxWasmUrl);

function XlsxSheetTabs({ controller, label }: { controller: XlsxViewerController; label: string }) {
  const { activeTabIndex, setActiveTabIndex, tabs } = controller;

  if (tabs.length <= 1) {
    return null;
  }

  const selectTab = (tabIndex: number) => {
    setActiveTabIndex(tabIndex);
    logger.debug("[PreviewPane] Excel 工作表已切换", {
      sheetIndex: tabIndex,
      sheetName: tabs[tabIndex]?.name,
    });
  };

  return (
    <Tabs
      value={String(activeTabIndex)}
      onValueChange={(next) => {
        const index = Number(next);
        if (Number.isInteger(index) && index >= 0 && index < tabs.length) {
          selectTab(index);
        }
      }}
      className="shrink-0"
    >
      <TabsList
        variant="line"
        aria-label={label}
        className="flex min-h-0 w-full shrink-0 justify-start gap-1 overflow-x-auto rounded-none border-b border-border bg-surface px-2 py-1"
      >
        {tabs.map((tab, tabIndex) => (
          <TabsTrigger
            key={tab.id}
            value={String(tabIndex)}
            title={tab.name}
            className="min-h-7 max-w-48 flex-none truncate rounded-md border-0 px-2 text-ui-sm text-foreground-subtle after:hidden hover:bg-hover hover:text-foreground data-active:bg-selected data-active:text-foreground"
          >
            <span className="truncate">{tab.name}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

function XlsxPreviewError({
  error,
  message,
  sourcePath,
}: {
  error: Error;
  message: string;
  sourcePath: string;
}) {
  useEffect(() => {
    logger.error("[PreviewPane] Excel 文件解析失败", {
      path: sourcePath,
      error: error.message,
    });
  }, [error, sourcePath]);

  return (
    <div className="p-3 text-ui-base text-destructive" role="alert">
      {message}
    </div>
  );
}

export function PreviewPaneOfficeXlsxContent({
  buffer,
  errorMessage,
  isDark,
  onOpenBrowserUrl,
  sourcePath,
}: {
  buffer: ArrayBuffer;
  errorMessage: string;
  isDark: boolean;
  onOpenBrowserUrl?: (url: string) => void;
  sourcePath: string;
}) {
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const { intl } = useLCodeIntl();
  const sheetTabsLabel = intl.formatMessage({ id: "codeViewer.excel.sheetTabs" });
  // react-xlsx 的默认工具栏同时承载编辑动作和 sheet tabs。
  // 预览关闭默认工具栏后会丢失多表导航，因此只通过 toolbar render prop 补回只读 sheet tabs。
  const renderSheetTabs = useCallback(
    (controller: XlsxViewerController) => (
      <XlsxSheetTabs controller={controller} label={sheetTabsLabel} />
    ),
    [sheetTabsLabel],
  );
  useEffect(() => {
    const root = viewerRef.current;
    return root ? installDocumentLinkSafety(root, onOpenBrowserUrl) : undefined;
  }, [onOpenBrowserUrl]);

  return (
    <div
      ref={viewerRef}
      className="h-full min-h-0 w-full min-w-0 overflow-hidden bg-background"
      data-office-preview-kind="excel"
    >
      <XlsxViewer
        file={buffer}
        fileName={sourcePath}
        height="100%"
        isDark={isDark}
        readOnly
        rounded={false}
        showDefaultToolbar={false}
        toolbar={renderSheetTabs}
        loadingState={
          <div
            aria-busy="true"
            className="h-full min-h-0 w-full bg-background"
            data-office-preview-pending
          />
        }
        errorState={(error) => (
          <XlsxPreviewError error={error} message={errorMessage} sourcePath={sourcePath} />
        )}
        fileTooLargeState={() => (
          <div className="p-3 text-ui-base text-destructive" role="alert">
            {errorMessage}
          </div>
        )}
      />
    </div>
  );
}
