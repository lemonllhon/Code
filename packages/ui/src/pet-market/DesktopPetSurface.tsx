import { createPortal } from "react-dom";
import { Eye, EyeOff } from "lucide-react";
import { useState, type DragEvent } from "react";
import { useDesktopPetWindow } from "@/hooks/useDesktopPetWindow.js";
import { usePetMarket } from "@/hooks/usePetMarket.js";
import { useDesktopPetDrag } from "@/hooks/useDesktopPetDrag.js";
import { useDesktopPetInputRegions } from "@/hooks/useDesktopPetInputRegions.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { OwnerDocumentProvider } from "@/components/ui/owner-document.js";
import { PetSprite, type PetExpression } from "./PetSprite.js";
import { PetMarketDialog } from "./PetMarketDialog.js";
import { PetTaskBubble } from "./PetTaskBubble.js";
import type { PetSessionSummary } from "./currentSessionPetSummary.js";
import "./desktopPet.css";

function PetBody({
  id,
  name,
  status,
  onActivate,
  drag,
}: {
  id: string;
  name: string;
  status: PetExpression;
  onActivate: () => void;
  drag: ReturnType<typeof useDesktopPetDrag>;
}) {
  const { intl } = useLCodeIntl();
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
      className="flex h-32 w-28 shrink-0 items-center justify-center self-center rounded-lg text-ui-sm focus-visible:outline-2 focus-visible:outline-brand [app-region:no-drag]"
    >
      <PetSprite id={id} installed animated expression={status} action={action} size={112} />
    </button>
  );
}
export function DesktopPetSurface({
  id,
  ready,
  suspended,
  showToggle = true,
  targetKey,
  activity,
  onActivate,
  onDrop,
  onDragOver,
}: {
  id: string;
  ready: boolean;
  suspended: boolean;
  showToggle?: boolean;
  targetKey: string;
  activity: PetSessionSummary;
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
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  useDesktopPetInputRegions(
    visible ? native.session?.handle : undefined,
    surface,
    drag.dragging,
    activity.status === "running",
  );
  const [marketOpen, setMarketOpen] = useState(false);
  const bubbleOpen =
    activity.status === "running" || activity.status === "needsInput" || drag.dragging;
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
                ref={setSurface}
                data-testid="desktop-pet-surface"
                aria-label={pet.name}
                data-dragging={drag.dragging}
                data-scale={native.state?.petScale ?? 1}
                data-bubble-open={bubbleOpen}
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
                className="desktop-pet-surface flex h-full w-full touch-none select-none flex-col justify-end gap-2 overflow-hidden p-2 text-foreground"
                onDragOverCapture={onDragOver}
                onDropCapture={onDrop}
              >
                <PetTaskBubble
                  activity={activity}
                  name={pet.name}
                  shown={bubbleOpen}
                  dragHandlers={drag.handlers}
                />
                <PetBody
                  id={pet.id}
                  name={pet.name}
                  status={activity.status}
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
