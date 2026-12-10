import appLogoUrl from "@/shared/assets/app-logo.svg";
import { cn } from "@/shared/lib/utils.js";

/** 应用徽标：透明底火红回望狐狸，与桌面及官网使用同一份 SVG。 */
export function LCodeAboutLogo({ className }: { className?: string }) {
  return <img src={appLogoUrl} alt="" className={cn("shrink-0", className)} draggable={false} />;
}

export function LCodeWordmarkLogo({ className }: { className?: string }) {
  return <img src={appLogoUrl} alt="" className={cn("shrink-0", className)} draggable={false} />;
}
