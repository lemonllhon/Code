import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card.js";

export function AppearanceGroup({
  title,
  description,
  actions,
  children,
  testId,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Card size="sm" className="min-w-0" data-testid={testId}>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui-base font-medium">{title}</h3>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
        {description ? (
          <p className="text-ui-caption text-foreground-subtle">{description}</p>
        ) : null}
        {children}
      </CardContent>
    </Card>
  );
}
