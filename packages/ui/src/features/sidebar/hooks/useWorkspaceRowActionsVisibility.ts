import { useCallback, useRef, useState, type FocusEvent, type MouseEvent } from "react";
import { isSidebarLspSlotTarget } from "../tree/SidebarLspHoverCard.js";

export function useWorkspaceRowActionsVisibility({
  hasSourceReadError,
  showRemoteConnectionErrorNotice,
  projectContextOpen,
}: {
  hasSourceReadError: boolean;
  showRemoteConnectionErrorNotice: boolean;
  projectContextOpen: boolean;
}) {
  const [workspaceRowHovered, setWorkspaceRowHovered] = useState(false);
  const [workspaceRowFocusWithin, setWorkspaceRowFocusWithin] = useState(false);
  const [workspaceActionMenuOpen, setWorkspaceActionMenuOpen] = useState(false);
  const [isHoverNone] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: none)").matches,
  );
  const rowPointerInsideRef = useRef(false);
  const lspTooltipOpenRef = useRef(false);

  const handleLspTooltipOpenChange = useCallback((nextOpen: boolean) => {
    lspTooltipOpenRef.current = nextOpen;
    if (!nextOpen && !rowPointerInsideRef.current) setWorkspaceRowHovered(false);
  }, []);

  const rowInteractionHandlers = {
    onMouseEnter: (event: MouseEvent<HTMLElement>) => {
      rowPointerInsideRef.current = true;
      // 根因：LSP 图标移至右侧「更多」前且常显后，直接悬停图标若立刻挂载更多/文件树/新建按钮，
      // 会把图标向左推离光标并引发误点；仅当指针落入非 LSP 区域时展开其余行操作。
      if (!isSidebarLspSlotTarget(event.target)) setWorkspaceRowHovered(true);
    },
    onMouseMove: (event: MouseEvent<HTMLElement>) => {
      if (!workspaceRowHovered && !isSidebarLspSlotTarget(event.target)) {
        setWorkspaceRowHovered(true);
      }
    },
    onMouseLeave: () => {
      rowPointerInsideRef.current = false;
      if (!lspTooltipOpenRef.current) setWorkspaceRowHovered(false);
    },
    onFocusCapture: () => setWorkspaceRowFocusWithin(true),
    onBlurCapture: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setWorkspaceRowFocusWithin(false);
      }
    },
  };

  const shouldMountWorkspaceRowActions =
    // workspace action 以前常驻 DOM，仅靠 opacity 隐藏；相邻 tooltip 会在
    // 浮层定位完成前误认隐藏 trigger，短暂显示到错误位置。改为交互时挂载，菜单打开时保活。
    // 读取错误行需要稳定的操作区宽度，防止错误入口在按下与抬起之间因聚焦挂载按钮而移位。
    hasSourceReadError ||
    showRemoteConnectionErrorNotice ||
    workspaceRowHovered ||
    workspaceRowFocusWithin ||
    workspaceActionMenuOpen ||
    projectContextOpen ||
    isHoverNone;

  return {
    workspaceActionMenuOpen,
    setWorkspaceActionMenuOpen,
    shouldMountWorkspaceRowActions,
    handleLspTooltipOpenChange,
    rowInteractionHandlers,
  };
}
