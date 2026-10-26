import { usePetMarket } from "@/hooks/usePetMarket.js";
import { usePetActivity } from "@/hooks/usePetActivity.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { type QuickConversationScope } from "@/quick-conversation/quickConversationTasks.js";
import { PetSprite, type PetAction, type PetExpression } from "./PetSprite.js";
import "./petCompanion.css";

function RoamingCompanion({
  id,
  name,
  status,
  onActivate,
  compact,
}: {
  id: string;
  name: string;
  status: PetExpression;
  onActivate: () => void;
  compact?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const [hovered, setHovered] = useState(false),
    [focused, setFocused] = useState(false);
  const [direction, setDirection] = useState<PetAction>("runningRight");
  const [reduced, setReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const held = hovered || focused;
  // 等待和完成并不代表仍在执行；往返只由原 Controller 的 running 投影放行。
  const blocked = status !== "running";
  const action = held ? "waving" : blocked ? "idle" : reduced ? undefined : direction;
  return (
    <div
      data-testid="pet-runway"
      className={`pet-companion-runway${compact ? " pet-companion-native" : ""}`}
    >
      <div className="pet-companion-path">
        <div
          data-testid="pet-patrol-runner"
          data-paused={held || blocked || reduced}
          className="pet-companion-runner"
          onAnimationIteration={(event) => {
            if (event.target === event.currentTarget)
              setDirection(Math.floor(event.elapsedTime / 8) % 2 ? "runningLeft" : "runningRight");
          }}
        >
          <button
            type="button"
            data-testid="pet-companion"
            data-status={status}
            onClick={onActivate}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onDragEnter={() => setHovered(true)}
            onDragLeave={() => setHovered(false)}
            aria-label={intl.formatMessage({ id: "petMarket.talkTo" }, { name })}
            className="flex w-20 items-center justify-center rounded-lg p-1 focus-visible:outline-2 focus-visible:outline-brand [app-region:no-drag]"
          >
            <PetSprite id={id} installed expression={status} action={action} animated />
          </button>
        </div>
      </div>
    </div>
  );
}

function ActiveCompanion({
  id,
  name,
  scope,
  onActivate,
  compact,
}: {
  id: string;
  name: string;
  scope: QuickConversationScope;
  onActivate: () => void;
  compact?: boolean;
}) {
  const status = usePetActivity(scope);
  return (
    <RoamingCompanion
      id={id}
      name={name}
      status={status}
      onActivate={onActivate}
      compact={compact}
    />
  );
}
export function PetCompanion({
  scope,
  onActivate,
  compact,
}: {
  scope: QuickConversationScope;
  onActivate: () => void;
  compact?: boolean;
}) {
  const { library } = usePetMarket();
  const pet = library.items.find((pet) => pet.id === library.activeId);
  return pet ? (
    <ActiveCompanion
      id={pet.id}
      name={pet.name}
      scope={scope}
      onActivate={onActivate}
      compact={compact}
    />
  ) : null;
}
import { useEffect, useState } from "react";
