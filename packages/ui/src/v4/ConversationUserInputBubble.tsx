import type { ReactNode } from "react";

export function ConversationUserInputBubble({ children }: { children: ReactNode }) {
  return (
    <div
      data-v4-user-input-bubble="true"
      // 按消息行宽度保留左侧留白，主会话和窄侧栏复用同一布局。
      className="flex w-fit min-w-0 max-w-[min(90%,var(--container-xl))] flex-col gap-2 rounded-xl bg-accent px-4 py-2 text-ui-base text-accent-foreground"
    >
      {children}
    </div>
  );
}
