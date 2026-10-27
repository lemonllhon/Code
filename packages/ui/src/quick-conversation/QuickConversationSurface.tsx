import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MessageSquare, Pin, PinOff, X } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog.js";
import { OwnerDocumentProvider } from "@/components/ui/owner-document.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useQuickConversationWindow } from "@/hooks/useQuickConversationWindow.js";
import { useShortcutCommandLabel } from "@/shortcuts/useShortcutBindings.js";
import { prepareEditorOwnerDocumentMove } from "@/prompt-editor/editorOwnerDocument.js";
import { PetCompanion } from "@/pet-market/PetCompanion.js";
import type { PetSessionSummary } from "@/pet-market/currentSessionPetSummary.js";
import { DesktopPetSurface } from "@/pet-market/DesktopPetSurface.js";
import { PetMarketLauncher } from "@/pet-market/PetMarketDialog.js";
import { usePetMarket } from "@/hooks/usePetMarket.js";
import { usePetDisplaySettings } from "@/hooks/usePetDisplaySettings.js";
import { petDisplaySurfaces } from "@lcode/shared";
import type { ConversationDropTargetController } from "@/v4/composer/conversationDropTarget.js";
import {
  QuickConversationPanel,
  type QuickConversationPanelProps,
} from "./QuickConversationPanel.js";

export interface QuickConversationSurfaceProps extends Omit<
  QuickConversationPanelProps,
  "active" | "onReturn" | "setSlot"
> {
  enabled?: boolean;
  petActivity: PetSessionSummary;
  dropController?: ConversationDropTargetController | null;
  children: ReactNode;
}

/** 原生/页内呈现共用同一 portal 和 Composer，Main 不持有会话事实。 */
export function QuickConversationSurface({
  enabled: requestedEnabled = true,
  petActivity,
  dropController,
  children,
  onSelectSession,
  onStartDraft,
  ...panel
}: QuickConversationSurfaceProps) {
  const { intl } = useLCodeIntl();
  const display = usePetDisplaySettings();
  // CF 远控只使用原 Composer，不登记快捷目标或保留宠物入口占位。
  const enabled = requestedEnabled && !display.remoteControl;
  const { library } = usePetMarket();
  const hasPet = library.items.some((pet) => pet.id === library.activeId);
  const shortcutLabel = useShortcutCommandLabel("openQuickConversation");
  const home = useRef<HTMLDivElement>(null);
  const [host] = useState(() => {
    const node = document.createElement("div");
    node.className = "w-full min-w-0";
    return node;
  });
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<"inline" | "native">("inline");
  const [failure, setFailure] = useState(false);
  const targetKey = JSON.stringify([
    panel.workspaceIdentity?.trim() || panel.workspacePath,
    panel.remoteSessionId ?? null,
    panel.sessionId,
  ]);
  const [openedTarget, setOpenedTarget] = useState<string | null>(null);
  const open = enabled && openedTarget === targetKey;
  const placements = petDisplaySurfaces(display.mode, open);
  const hasConversationPet = hasPet && display.ready && placements.conversation;
  const showQuickPet = hasPet && display.ready && placements.quick;
  const hidePetBar = hasPet && display.ready && display.mode === "all" && open;
  const close = useCallback(() => setOpenedTarget(null), []);
  const native = useQuickConversationWindow({ enabled, targetKey, onWake: start, onHide: close });
  function start() {
    const nativeOpened = native.available && native.open();
    // 已展开时 setState 不会再次提交，快捷唤起仍须把失焦/被遮挡的原生窗口提到前面。
    if (nativeOpened && open && mode === "native") native.show();
    setFailure(native.available && !nativeOpened);
    setMode(nativeOpened ? "native" : "inline");
    setOpenedTarget(targetKey);
  }
  const nativeOpen = open && mode === "native" && native.session !== null;
  const ownerDocument = nativeOpen ? native.session!.document : document;
  const nativeWasOpen = useRef(false);
  useEffect(() => {
    if (!enabled || (openedTarget !== null && openedTarget !== targetKey)) setOpenedTarget(null);
  }, [enabled, openedTarget, targetKey]);
  useLayoutEffect(() => {
    const destination = open && slot ? slot : home.current;
    const reconnectEditor = prepareEditorOwnerDocumentMove(
      host,
      destination?.ownerDocument ?? host.ownerDocument,
    );
    destination?.appendChild(host);
    reconnectEditor();
    if (open && slot) {
      host.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
      if (nativeOpen) native.show();
    }
    if (!nativeOpen && nativeWasOpen.current) native.hide();
    nativeWasOpen.current = nativeOpen;
  }, [host, open, slot, nativeOpen, native.show, native.hide]);
  useLayoutEffect(() => () => host.remove(), [host]);
  const returnToOwner = () => {
    if (nativeOpen) native.focusOwner();
    close();
  };
  const bodyProps: QuickConversationPanelProps = {
    ...panel,
    active: open,
    setSlot,
    onReturn: returnToOwner,
    onSelectSession: onSelectSession
      ? (id) => {
          returnToOwner();
          onSelectSession(id);
        }
      : undefined,
    onStartDraft: onStartDraft
      ? () => {
          returnToOwner();
          onStartDraft();
        }
      : undefined,
  };
  const dropHandlers = {
    onDragOverCapture: (event: React.DragEvent<HTMLElement>) => {
      dropController?.onDragOver(event);
      event.stopPropagation();
    },
    onDragLeaveCapture: (event: React.DragEvent<HTMLElement>) => {
      dropController?.onDragLeave(event);
      event.stopPropagation();
    },
    onDropCapture: (event: React.DragEvent<HTMLElement>) => {
      dropController?.onDrop(event);
      event.stopPropagation();
    },
  };
  return (
    <>
      {enabled ? (
        <div
          data-testid="conversation-pet-bar"
          hidden={hidePetBar}
          className={`group/pet-bar min-w-0 items-center gap-1 px-2 pb-1 ${hidePetBar ? "hidden" : "flex"}`}
        >
          <div
            className="min-w-0 flex-1"
            onDragOverCapture={dropHandlers.onDragOverCapture}
            onDropCapture={(event) => {
              dropController?.onDrop(event);
              event.stopPropagation();
              start();
            }}
          >
            {hasConversationPet ? (
              <PetCompanion
                status={petActivity.status}
                onActivate={() => {
                  start();
                  host.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
                }}
              />
            ) : null}
          </div>
          <div
            data-testid="pet-runway-controls"
            className={
              hasConversationPet
                ? "flex shrink-0 flex-col items-center gap-1 opacity-0 transition-opacity group-hover/pet-bar:opacity-100 group-focus-within/pet-bar:opacity-100"
                : "flex shrink-0 items-center gap-1"
            }
          >
            <DesktopPetSurface
              id={native.id}
              ready={native.ready}
              suspended={!display.ready || !placements.desktop}
              showToggle={display.ready && (display.mode === "all" || display.mode === "desktop")}
              targetKey={targetKey}
              activity={petActivity}
              onActivate={() => {
                start();
                host.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
              }}
              onDragOver={dropHandlers.onDragOverCapture}
              onDrop={(event) => {
                dropController?.onDrop(event);
                event.stopPropagation();
                start();
              }}
            />
            {display.mode !== "off" ? <PetMarketLauncher compact /> : null}
            {!hasConversationPet ? (
              <Button
                data-testid="quick-conversation-open"
                variant="ghost"
                size="sm"
                className="gap-1 text-ui-sm text-foreground-subtle"
                onClick={start}
                aria-expanded={open}
                title={native.available ? shortcutLabel : undefined}
              >
                <MessageSquare className="size-3.5" />
                {intl.formatMessage({ id: "quickConversation.title" })}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div ref={home} data-quick-conversation-home="true" className="w-full min-w-0" />
      <OwnerDocumentProvider document={ownerDocument}>
        {createPortal(children, host)}
      </OwnerDocumentProvider>
      <Dialog
        open={open && !nativeOpen}
        onOpenChange={(next) => setOpenedTarget(next ? targetKey : null)}
      >
        <DialogContent
          data-testid="quick-conversation-dialog"
          className="@container/conversation flex w-[36rem] flex-col gap-3 overflow-hidden p-3 sm:p-4"
          {...dropHandlers}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            home.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
          }}
        >
          <DialogTitle className="shrink-0 pr-10">
            {intl.formatMessage({ id: "quickConversation.title" })}
          </DialogTitle>
          <DialogDescription className="sr-only">{panel.workspacePath}</DialogDescription>
          {showQuickPet ? (
            <PetCompanion
              compact
              status={petActivity.status}
              onActivate={() =>
                host.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
              }
            />
          ) : null}
          {failure ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {intl.formatMessage({ id: "quickConversation.nativeFailed" })}
            </p>
          ) : null}
          <QuickConversationPanel {...bodyProps} />
        </DialogContent>
      </Dialog>
      {nativeOpen && native.session
        ? createPortal(
            <OwnerDocumentProvider document={native.session.document}>
              <main
                data-testid="quick-conversation-native"
                className="@container/conversation flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-popover p-3 text-ui-base text-foreground"
                {...dropHandlers}
              >
                <header
                  data-testid="quick-conversation-drag"
                  className="mb-3 flex shrink-0 select-none items-center justify-between gap-2 [app-region:drag]"
                >
                  <h1 className="min-w-0 truncate text-ui-base font-medium">
                    {intl.formatMessage({ id: "quickConversation.title" })}
                  </h1>
                  <div className="flex items-center gap-1 [app-region:no-drag]">
                    <Button
                      data-testid="quick-conversation-pin"
                      variant="ghost"
                      size="icon-sm"
                      aria-pressed={native.state?.alwaysOnTop ?? true}
                      aria-label={intl.formatMessage({
                        id:
                          native.state?.alwaysOnTop === false
                            ? "quickConversation.pin"
                            : "quickConversation.unpin",
                      })}
                      onClick={() => native.setAlwaysOnTop(!(native.state?.alwaysOnTop ?? true))}
                    >
                      {native.state?.alwaysOnTop === false ? <PinOff /> : <Pin />}
                    </Button>
                    <Button
                      data-testid="quick-conversation-hide"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={intl.formatMessage({ id: "quickConversation.hide" })}
                      onClick={close}
                    >
                      <X />
                    </Button>
                  </div>
                </header>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 [app-region:no-drag]">
                  {showQuickPet ? (
                    <PetCompanion
                      compact
                      status={petActivity.status}
                      onActivate={() =>
                        host.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
                      }
                    />
                  ) : null}
                  {native.state && !native.state.shortcutRegistered ? (
                    <p role="status" className="text-ui-sm text-foreground-subtle">
                      {intl.formatMessage({
                        id: native.state.shortcuts.length
                          ? "quickConversation.shortcutUnavailable"
                          : "quickConversation.shortcutDisabled",
                      })}
                    </p>
                  ) : (
                    <p className="text-ui-xs text-foreground-subtlest">{shortcutLabel}</p>
                  )}
                  <QuickConversationPanel {...bodyProps} />
                </div>
              </main>
            </OwnerDocumentProvider>,
            native.session.root,
          )
        : null}
    </>
  );
}
