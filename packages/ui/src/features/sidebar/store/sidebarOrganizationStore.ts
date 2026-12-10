import { createStore } from "zustand/vanilla";
import {
  emptySidebarOrganization,
  type SidebarEntryRef,
  type SidebarOrganization,
  type SidebarOrganizationRequest,
} from "@lcode/shared";

export type SidebarOrganizationDialog = {
  type:
    | "create"
    | "edit"
    | "rename"
    | "move"
    | "add"
    | "split"
    | "dissolve"
    | "target"
    | "undo"
    | "confirmPreviousSubmission";
  purpose?: "manage" | "create";
  sectionId?: string;
  entries?: SidebarEntryRef[];
};

export interface SidebarUnconfirmedSubmission {
  dialog: SidebarOrganizationDialog;
  request: SidebarOrganizationRequest;
  base: SidebarOrganization;
  defaultTargetEdited?: boolean;
  onApplied?: () => void;
}

export function createSidebarOrganizationStore() {
  return createStore<{
    snapshot: SidebarOrganization;
    ready: boolean;
    pending: boolean;
    unconfirmed: SidebarUnconfirmedSubmission | null;
    error: string | null;
    accept(snapshot: SidebarOrganization): void;
  }>((set) => ({
    snapshot: emptySidebarOrganization(),
    ready: false,
    pending: false,
    unconfirmed: null,
    error: null,
    accept: (snapshot) =>
      set((current) =>
        current.ready && snapshot.revision <= current.snapshot.revision
          ? current
          : { snapshot, ready: true, error: null },
      ),
  }));
}
