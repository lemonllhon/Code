import { useId } from "react";
import { cn } from "@/components/lib/utils.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export const generatedImageSurfaceClassName =
  "relative aspect-square w-full max-w-90 overflow-hidden rounded-xl border border-border bg-surface";

export function GeneratedImagePlaceholder({
  active = true,
  className,
  generating = false,
}: {
  active?: boolean;
  className?: string;
  generating?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const patternId = useId();
  return (
    <span
      className={cn(generatedImageSurfaceClassName, "block", className)}
      data-generated-image-placeholder={
        active ? (generating ? "generating" : "loading") : undefined
      }
      role={active ? "status" : undefined}
      aria-hidden={active ? undefined : true}
      aria-label={
        active
          ? intl.formatMessage({
              id: generating ? "chat.imageGeneration.generating" : "common.loading",
            })
          : undefined
      }
    >
      <svg
        viewBox="0 0 256 256"
        className="size-full text-foreground motion-safe:animate-pulse"
        aria-hidden="true"
      >
        <defs>
          <pattern id={patternId} width="64" height="64" patternUnits="userSpaceOnUse">
            {[
              0.34, 0.16, 0.11, 0.23, 0.12, 0.27, 0.16, 0.09, 0.22, 0.11, 0.31, 0.17, 0.09, 0.2,
              0.13, 0.29,
            ].map((opacity, index) => (
              <rect
                key={index}
                x={(index % 4) * 16 + 4}
                y={Math.floor(index / 4) * 16 + 4}
                width={8}
                height={8}
                rx={2}
                fill="currentColor"
                opacity={opacity}
              />
            ))}
          </pattern>
        </defs>
        <rect width="256" height="256" fill={`url(#${patternId})`} />
      </svg>
    </span>
  );
}
