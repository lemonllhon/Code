import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCommitReviewNavigationStore } from "@/features/git/store/commitReviewNavigationStore.js";
import { OwnerDocumentProvider } from "@/components/ui/owner-document.js";

// 来源树拥有执行服务上下文；这里只迁移 DOM 位置，不能在右侧复制审核控制器。
export function ReviewPanePortal({
  scope,
  open,
  inWindow = false,
  children,
}: {
  scope: string;
  open: boolean;
  inWindow?: boolean;
  children: (visible: boolean) => ReactNode;
}) {
  const host = useCommitReviewNavigationStore((state) => state.paneHosts[scope]);
  const navigation = useCommitReviewNavigationStore((state) => state.paneNavigation[scope]);
  useEffect(() => {
    if (open)
      useCommitReviewNavigationStore.getState().revealPane(scope, inWindow ? "window" : undefined);
    // 导航注册完成时补一次打开；隐藏和切工具不会改变注册 token，不能因迟到结果反复展开。
  }, [open, navigation, scope, inWindow]);
  return host
    ? createPortal(
        <OwnerDocumentProvider document={host.element.ownerDocument}>
          {children(open && host.visible)}
        </OwnerDocumentProvider>,
        host.element,
      )
    : null;
}
