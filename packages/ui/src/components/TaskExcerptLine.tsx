import type { LCodeTaskMeta } from "@lcode/shared";

import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function TaskExcerptLine({ task }: { task: LCodeTaskMeta }) {
  const { intl } = useLCodeIntl();
  const excerpt = task.readingExcerpt;
  if (!excerpt) return null;
  const text = (
    excerpt.text.trim().length < 16 && excerpt.request ? excerpt.request : excerpt.text
  ).trim();
  if (!text || text === task.title.trim()) return null;
  return (
    <span className="block min-w-0 truncate text-ui-sm text-foreground-subtle">
      {excerpt.kind === "history"
        ? intl.formatMessage({ id: "chat.reading.sidebarHistory" }, { text })
        : text}
    </span>
  );
}
