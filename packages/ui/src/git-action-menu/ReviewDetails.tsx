import type { ReactNode } from "react";
import { Disclosure } from "@/components/ui/disclosure.js";

export function ReviewDetails({
  title,
  children,
  defaultOpen = false,
  testId,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  testId?: string;
}) {
  return (
    <Disclosure
      defaultOpen={defaultOpen}
      label={title}
      className="min-w-0 text-ui-sm"
      triggerClassName="rounded-lg px-2 py-2 text-foreground-subtle hover:bg-hover"
      contentClassName="min-w-0 space-y-2 px-2 pb-2 pt-1"
      data-testid={testId}
    >
      {children}
    </Disclosure>
  );
}
