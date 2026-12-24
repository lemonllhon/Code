import { useState } from "react";
import { ShieldAlert, Trash2 } from "lucide-react";
import type { TeamMemoryEntry, TeamMember, TeamRoomMutation } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function TeamMemoryPanel({
  roomId,
  members,
  memories,
  onMutate,
}: {
  roomId: string;
  members: readonly TeamMember[];
  memories: readonly TeamMemoryEntry[];
  onMutate: (mutation: TeamRoomMutation) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [memoryScope, setMemoryScope] = useState<"group" | "role">("group");
  const [memoryRoleKey, setMemoryRoleKey] = useState(members[0]?.roleName ?? "chief");
  const [memoryTitle, setMemoryTitle] = useState("");
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryError, setMemoryError] = useState<string | null>(null);

  const handleAddMemory = async () => {
    const title = memoryTitle.trim();
    const content = memoryContent.trim();
    if (!title || !content) return;
    setMemoryError(null);
    try {
      await onMutate({
        kind: "addMemory",
        roomId,
        scope: memoryScope,
        scopeKey: memoryScope === "group" ? roomId : memoryRoleKey,
        title,
        content,
      });
      setMemoryTitle("");
      setMemoryContent("");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setMemoryError(
        msg.includes("TEAM_MEMORY_SECRET_BLOCKED") ? t("teamChat.room.memoryVaultBlocked") : msg,
      );
    }
  };

  const visibleMemories = memories.filter((entry) =>
    memoryScope === "group"
      ? entry.scope === "group" && entry.scopeKey === roomId
      : entry.scope === "role" && entry.scopeKey === memoryRoleKey,
  );

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex gap-1">
        <Button
          size="sm"
          variant={memoryScope === "group" ? "secondary" : "ghost"}
          onClick={() => setMemoryScope("group")}
          className="h-7 flex-1 text-ui-xs"
        >
          {t("teamChat.room.memoryGroupTab")}
        </Button>
        <Button
          size="sm"
          variant={memoryScope === "role" ? "secondary" : "ghost"}
          onClick={() => setMemoryScope("role")}
          className="h-7 flex-1 text-ui-xs"
        >
          {t("teamChat.room.memoryRoleTab")}
        </Button>
      </div>
      {memoryScope === "role" ? (
        <OptionSelect
          label={t("teamChat.room.memoryRoleTab")}
          size="sm"
          value={memoryRoleKey}
          onChange={setMemoryRoleKey}
          options={members.map((m) => ({
            value: m.roleName,
            label: `${m.displayName} (${m.roleName})`,
          }))}
          className="h-8 w-full rounded-lg text-ui-xs"
        />
      ) : null}
      <Input
        data-testid="team-memory-title-input"
        value={memoryTitle}
        onChange={(e) => setMemoryTitle(e.target.value)}
        placeholder={t("teamChat.room.memoryTitlePlaceholder")}
        className="h-8 text-ui-xs"
      />
      <textarea
        data-testid="team-memory-content-input"
        value={memoryContent}
        onChange={(e) => setMemoryContent(e.target.value)}
        rows={2}
        placeholder={t("teamChat.room.memoryContentPlaceholder")}
        className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-ui-xs text-foreground"
      />
      {memoryError ? (
        <div
          data-testid="team-memory-error"
          className="flex items-start gap-1.5 rounded-md border border-red-500/40 bg-red-500/10 p-2 text-ui-xs text-red-700 dark:text-red-300"
        >
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{memoryError}</span>
        </div>
      ) : null}
      <Button
        size="sm"
        data-testid="team-memory-save-btn"
        disabled={!memoryTitle.trim() || !memoryContent.trim()}
        onClick={() => void handleAddMemory()}
        className="h-7 text-ui-xs"
      >
        {t("teamChat.room.memorySaveBtn")}
      </Button>

      {visibleMemories.length === 0 ? (
        <p className="py-3 text-center text-ui-xs text-foreground-muted">
          {t("teamChat.room.memoryEmpty")}
        </p>
      ) : (
        visibleMemories.map((mem) => (
          <div
            key={mem.memoryId}
            data-testid={`team-memory-item-${mem.memoryId}`}
            className="rounded-lg border border-border bg-background p-2.5 text-ui-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-foreground">{mem.title}</span>
              <button
                type="button"
                onClick={() =>
                  void onMutate({
                    kind: "deleteMemory",
                    roomId,
                    memoryId: mem.memoryId,
                  })
                }
                className="text-foreground-subtlest hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-foreground-muted">
              {mem.content}
            </p>
          </div>
        ))
      )}
    </div>
  );
}
