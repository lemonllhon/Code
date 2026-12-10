import { createPortal } from "react-dom";
import { useLayoutEffect, useState, type DragEvent } from "react";
import { useDesktopPetWindow } from "@/features/pet-market/hooks/useDesktopPetWindow.js";
import { usePetMarket } from "@/features/pet-market/hooks/usePetMarket.js";
import { useDesktopPetDrag } from "@/features/pet-market/hooks/useDesktopPetDrag.js";
import { useDesktopPetInputRegions } from "@/features/pet-market/hooks/useDesktopPetInputRegions.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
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
      <PetSprite
        id={id}
        installed
        animated
        steppingMode="discrete"
        expression={status}
        action={action}
        size={112}
      />
    </button>
  );
}
export function DesktopPetSurface({
  id,
  target,
}: {
  id: string;
  target: {
    id: string;
    ready: boolean;
    visible: boolean;
    activity: PetSessionSummary;
    onActivate: () => void;
    onDrop: (event: DragEvent<HTMLElement>) => void;
    onDragOver: (event: DragEvent<HTMLElement>) => void;
  } | null;
}) {
  const { library } = usePetMarket();
  const pet = library.items.find((item) => item.id === library.activeId);
  const native = useDesktopPetWindow({
    id,
    interactiveTargetId: target?.ready ? target.id : undefined,
    enabled: Boolean(pet),
    suspended: !target?.visible,
  });
  const visible = native.visible && Boolean(native.session);
  const handle = visible ? native.interactionHandle : undefined;
  const drag = useDesktopPetDrag(handle);
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const activity = target?.activity;
  const prepared = useDesktopPetInputRegions(
    handle,
    surface,
    drag.dragging,
    activity?.status === "running",
  );
  useLayoutEffect(() => {
    if (!native.session) return;
    if (!visible) native.hide();
    else if (prepared) native.show();
  }, [visible, prepared, native.session, native.show, native.hide]);
  const [marketOpen, setMarketOpen] = useState(false);
  const bubbleOpen =
    activity?.status === "running" || activity?.status === "needsInput" || drag.dragging;
  if (!pet || !native.available) return null;
  return (
    <>
      {marketOpen ? <PetMarketDialog open onOpenChange={setMarketOpen} /> : null}
      {visible && native.session && target
        ? createPortal(
            <OwnerDocumentProvider document={native.session.document}>
              <main
                ref={setSurface}
                data-testid="desktop-pet-surface"
                aria-label={pet.name}
                data-dragging={drag.dragging}
                data-scale={native.state?.petScale ?? 1}
                data-bubble-open={bubbleOpen}
                inert={!prepared}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void native.showMenu().then((action) => {
                    if (action === "hide") native.dismiss();
                    if (action === "manage") {
                      native.focusOwner();
                      setMarketOpen(true);
                    }
                  });
                }}
                className="desktop-pet-surface flex h-full w-full touch-none select-none flex-col justify-end gap-2 overflow-hidden p-2 text-foreground"
                onDragOverCapture={prepared ? target.onDragOver : undefined}
                onDropCapture={prepared ? target.onDrop : undefined}
              >
                <PetTaskBubble
                  activity={target.activity}
                  name={pet.name}
                  shown={bubbleOpen}
                  dragHandlers={drag.handlers}
                />
                <PetBody
                  id={pet.id}
                  name={pet.name}
                  status={target.activity.status}
                  onActivate={() => {
                    if (prepared) target.onActivate();
                  }}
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
