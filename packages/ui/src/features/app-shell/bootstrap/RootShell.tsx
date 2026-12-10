import type { ReactNode } from "react";
import { AlertDialogHost } from "@/shared/components/AlertDialogHost.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import { CuaPermissionObservationAttachment } from "@/features/cua-permission/CuaPermissionObservationAttachment.js";
import { SidebarOrganizationProvider } from "@/features/sidebar/hooks/useSidebarOrganization.js";

export function RootShell({
  children,
  sidebarDesktop,
}: {
  children: ReactNode;
  sidebarDesktop?: boolean;
}) {
  // Web 远控在手机浏览器里不能用固定 100vh，
  // 地址栏收放会让底部输入区被裁到视口外；根节点改用动态视口高度。
  return (
    <div className="relative h-dvh">
      {sidebarDesktop === undefined ? (
        children
      ) : (
        <SidebarOrganizationProvider isDesktop={sidebarDesktop}>
          {children}
        </SidebarOrganizationProvider>
      )}
      <CuaPermissionObservationAttachment />
      <AlertDialogHost />
      <ConfirmDialogHost />
    </div>
  );
}
