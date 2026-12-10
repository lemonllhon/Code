import { createContext, useContext, type ReactNode } from "react";
import type { RemoteDeviceManagement } from "@/features/settings/remote-control/hooks/useRemoteDeviceManagement.js";
import type { DesktopWorkspaceReconnect } from "./windowWorkspaceReconnect.js";

const Context = createContext<{
  model: RemoteDeviceManagement;
  suspended: boolean;
  suspendedWithinSettings?: boolean;
  reconnectWorkspace?: DesktopWorkspaceReconnect;
  forgetCommittedWorkspaceHistory?(workspaceKey: string): Promise<void>;
  manage(): void;
} | null>(null);
export function RemoteProjectDevicesProvider({
  value,
  children,
}: {
  value: NonNullable<ReturnType<typeof useRemoteProjectDevices>>;
  children: ReactNode;
}) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useRemoteProjectDevices() {
  return useContext(Context);
}
