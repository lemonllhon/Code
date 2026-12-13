import type { ReactNode } from "react";
import { SettingsSurfaceCard } from "@/features/settings/shell/SettingsPrimitives.js";

export function AppearanceGroup({
  icon,
  title,
  description,
  actions,
  children,
  testId,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <SettingsSurfaceCard
      icon={icon}
      title={title}
      description={description}
      action={actions}
      testId={testId}
      contentClassName="space-y-4"
    >
      {children}
    </SettingsSurfaceCard>
  );
}
