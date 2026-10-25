import { PawPrint } from "lucide-react";
import { usePetImage } from "@/hooks/usePetMarket.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import "./petSprite.css";

export type PetExpression = "idle" | "running" | "needsInput" | "ready" | "error" | "offline";
export const petActions = [
  "idle",
  "runningRight",
  "runningLeft",
  "waving",
  "jumping",
  "failed",
  "waiting",
  "running",
  "review",
] as const;
export type PetAction = (typeof petActions)[number];
const expressions: Record<PetExpression, PetAction> = {
  idle: "idle",
  running: "running",
  needsInput: "waiting",
  ready: "review",
  error: "failed",
  offline: "idle",
};
export function PetSprite({
  id,
  installed = false,
  expression = "idle",
  size = 72,
  animated = false,
  action,
}: {
  id: string;
  installed?: boolean;
  expression?: PetExpression;
  size?: number;
  animated?: boolean;
  action?: PetAction;
}) {
  const { media, failed } = usePetImage(id, installed);
  return (
    <PetSpriteFrame
      id={id}
      media={media}
      failed={failed}
      expression={expression}
      size={size}
      animated={animated}
      action={action}
    />
  );
}
export function PetSpriteFrame({
  id,
  media,
  failed = false,
  expression = "idle",
  size = 72,
  animated = false,
  action,
}: {
  id: string;
  media: ReturnType<typeof usePetImage>["media"];
  failed?: boolean;
  expression?: PetExpression;
  size?: number;
  animated?: boolean;
  action?: PetAction;
}) {
  const { intl } = useLCodeIntl();
  const currentAction = action ?? expressions[expression];
  const count = media?.image.version === 2 ? 11 : 9;
  const height = media ? (size * (media.image.height / count)) / (media.image.width / 8) : size;
  return (
    <span
      aria-hidden="true"
      data-testid="pet-sprite"
      data-pet-id={id}
      data-expression={expression}
      data-action={currentAction}
      title={intl.formatMessage({ id: `petMarket.action.${currentAction}` })}
      data-media={media ? "ready" : failed ? "error" : "loading"}
      className="inline-block shrink-0 overflow-hidden"
      style={{ width: size, height }}
    >
      {media ? (
        <span
          className="pet-market-sprite block"
          data-animated={animated}
          style={{
            width: "800%",
            height: "100%",
            backgroundImage: `url("${media.url}")`,
            backgroundSize: `100% ${count * 100}%`,
            backgroundPositionY: `${(petActions.indexOf(currentAction) / (count - 1)) * 100}%`,
          }}
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center rounded-lg bg-surface text-foreground-subtlest">
          <PawPrint className="size-7" />
        </span>
      )}
    </span>
  );
}
