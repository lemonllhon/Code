import { cn } from "@/shared/lib/utils.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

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
  const status = intl.formatMessage({
    id: generating ? "chat.imageGeneration.generating" : "common.loading",
  });
  return (
    <span
      className={cn(generatedImageSurfaceClassName, "block", className)}
      data-generated-image-placeholder={
        active ? (generating ? "generating" : "loading") : undefined
      }
      role={active ? "status" : undefined}
      aria-hidden={active ? undefined : true}
      aria-label={active ? status : undefined}
    >
      <span
        className="absolute inset-0 hidden items-center justify-center text-ui-sm text-foreground-subtle motion-reduce:flex"
        aria-hidden="true"
      >
        {status}
      </span>
      <svg
        viewBox="0 0 256 256"
        className="size-full text-foreground motion-reduce:hidden"
        aria-hidden="true"
      >
        {Array.from({ length: 144 }, (_, index) => (
          <rect
            key={index}
            x={(index % 12) * 20 + 15}
            y={Math.floor(index / 12) * 20 + 15}
            width={6}
            height={6}
            rx={2}
            fill="currentColor"
            opacity={0.14}
            className={active ? "generated-image-cell" : undefined}
            style={{ animationDelay: `${-((index * 137 + Math.floor(index / 12) * 83) % 2400)}ms` }}
          />
        ))}
      </svg>
    </span>
  );
}
