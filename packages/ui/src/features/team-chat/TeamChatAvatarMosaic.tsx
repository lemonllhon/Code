import { cn } from "@/shared/lib/utils.js";

const COLOR_STYLES: Record<string, string> = {
  blue: "bg-blue-600/90 text-white",
  emerald: "bg-emerald-600/90 text-white",
  cyan: "bg-cyan-600/90 text-white",
  orange: "bg-orange-500/90 text-white",
  purple: "bg-purple-600/90 text-white",
  pink: "bg-pink-600/90 text-white",
  rose: "bg-rose-600/90 text-white",
  amber: "bg-amber-600/90 text-white",
  indigo: "bg-indigo-600/90 text-white",
  slate: "bg-slate-600/90 text-white",
};

export function memberColorClass(color?: string): string {
  return COLOR_STYLES[color ?? "blue"] ?? COLOR_STYLES.blue!;
}

export function TeamMemberAvatar({
  avatar,
  color,
  size = "md",
  className,
}: {
  avatar: string;
  color?: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const sizeClass =
    size === "xs" ? "size-5 text-ui-xs" : size === "sm" ? "size-6 text-ui-xs" : "size-8 text-ui-sm";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none",
        sizeClass,
        memberColorClass(color),
        className,
      )}
    >
      {avatar.slice(0, 2)}
    </span>
  );
}

export function TeamChatAvatarMosaic({
  members,
  size = "sm",
  className,
}: {
  members: ReadonlyArray<{ avatar: string; color?: string }>;
  size?: "sm" | "md";
  className?: string;
}) {
  const cells = members.slice(0, 4);
  const boxClass =
    size === "sm" ? "size-6 p-0.5 gap-0.5 rounded-md" : "size-10 p-1 gap-0.5 rounded-lg";
  return (
    <span
      className={cn(
        "grid shrink-0 grid-cols-2 grid-rows-2 bg-surface-subtle border border-border/60 overflow-hidden",
        boxClass,
        className,
      )}
    >
      {[0, 1, 2, 3].map((idx) => {
        const cell = cells[idx];
        return (
          <span
            key={idx}
            className={cn(
              "flex items-center justify-center rounded-sm text-ui-xs font-bold leading-none select-none",
              cell ? memberColorClass(cell.color) : "bg-muted/60 text-transparent",
            )}
          >
            {cell ? cell.avatar.slice(0, 1) : ""}
          </span>
        );
      })}
    </span>
  );
}
