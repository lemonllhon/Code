import { createPortal } from "react-dom";
import { Eye, EyeOff } from "lucide-react";
import { useState, type DragEvent } from "react";
import { useDesktopPetWindow } from "@/hooks/useDesktopPetWindow.js";
import { usePetMarket } from "@/hooks/usePetMarket.js";
import { usePetActivity } from "@/hooks/usePetActivity.js";
import { useDesktopPetDrag } from "@/hooks/useDesktopPetDrag.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { OwnerDocumentProvider } from "@/components/ui/owner-document.js";
import type { QuickConversationScope } from "@/quick-conversation/quickConversationTasks.js";
import { PetSprite } from "./PetSprite.js";
import { PetMarketDialog } from "./PetMarketDialog.js";
import "./desktopPet.css";

function PetBody({
  id,
  name,
  scope,
  onActivate,
  drag,
}: {
  id: string;
  name: string;
  scope: QuickConversationScope;
  onActivate: () => void;
  drag: ReturnType<typeof useDesktopPetDrag>;
}) {
  const { intl } = useLCodeIntl();
  const status = usePetActivity(scope);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // 非运行统一待机，状态文字仍保留原任务事实；手势方向优先于悬停挥手。
  const action =
    drag.action ?? (hovered || focused ? "waving" : status === "running" ? undefined : "idle");
  return (
    <button
      type="button"
      data-testid="desktop-pet-body"
      data-status={status}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={(event) => setFocused(event.currentTarget.matches(":focus-visible"))}
      onBlur={() => setFocused(false)}
      onClick={(event) => {
        if (!drag.suppressClick(event.detail === 0)) onActivate();
      }}
      {...drag.handlers}
      aria-label={intl.formatMessage({ id: "petMarket.talkTo" }, { name })}
      title={intl.formatMessage({ id: "petMarket.dragDesktop" })}
      className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-1 rounded-lg text-ui-sm focus-visible:outline-2 focus-visible:outline-brand [app-region:no-drag]"
    >
      <PetSprite id={id} installed animated expression={status} action={action} size={112} />
      <span className="desktop-pet-status max-w-full truncate rounded-md bg-popover/90 px-2 py-1 text-ui-xs text-foreground shadow-sm">
        {intl.formatMessage({ id: `quickConversation.status.${status}` })}
      </span>
    </button>
  );
}
export function DesktopPetSurface({
  id,
  ready,
  suspended,
  showToggle = true,
  targetKey,
  scope,
  onActivate,
  onDrop,
  onDragOver,
}: {
  id: string;
  ready: boolean;
  suspended: boolean;
  showToggle?: boolean;
  targetKey: string;
  scope: QuickConversationScope;
  onActivate: () => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
}) {
  const { intl } = useLCodeIntl();
  const { library } = usePetMarket();
  const pet = library.items.find((item) => item.id === library.activeId);
  const native = useDesktopPetWindow({ id, ready, targetKey, enabled: Boolean(pet), suspended });
  const visible = native.visible && Boolean(native.session);
  const drag = useDesktopPetDrag(visible ? native.session?.handle : undefined);
  const [marketOpen, setMarketOpen] = useState(false);
  const label = intl.formatMessage({
    id: visible ? "petMarket.hideDesktop" : "petMarket.showDesktop",
  });
  if (!pet || !native.available) return null;
  return (
    <>
      {marketOpen ? <PetMarketDialog open onOpenChange={setMarketOpen} /> : null}
      {showToggle ? (
        <Button
          variant="ghost"
          size="icon-sm"
          data-testid="desktop-pet-toggle"
          disabled={!ready}
          aria-pressed={visible}
          aria-label={label}
          title={label}
          onClick={() => (visible ? native.hide() : native.show())}
        >
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </Button>
      ) : null}
      {showToggle && native.failed ? (
        <span role="alert" className="text-ui-xs text-destructive">
          {intl.formatMessage({ id: "petMarket.windowFailed" })}
        </span>
      ) : null}
      {visible && native.session
        ? createPortal(
            <OwnerDocumentProvider document={native.session.document}>
              <main
                data-testid="desktop-pet-surface"
                aria-label={pet.name}
                data-dragging={drag.dragging}
                data-scale={native.state?.petScale ?? 1}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void native.showMenu().then((action) => {
                    if (action === "hide") native.hide();
                    if (action === "manage") {
                      native.focusOwner();
                      setMarketOpen(true);
                    }
                  });
                }}
                className="desktop-pet-surface flex h-full w-full touch-none select-none flex-col gap-1 overflow-hidden p-1.5 text-foreground"
                onDragOverCapture={onDragOver}
                onDropCapture={onDrop}
              >
                <PetBody
                  id={pet.id}
                  name={pet.name}
                  scope={scope}
                  onActivate={onActivate}
                  drag={drag}
                />
              </main>
            </OwnerDocumentProvider>,
            native.session.root,
          )
        : null}
    </>
  );
}
