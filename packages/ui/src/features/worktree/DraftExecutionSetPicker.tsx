import type { ExecutionSetSnapshot } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";

export function DraftExecutionSetPicker({
  id,
  snapshots,
  ready,
  disabled,
  onSelect,
}: {
  id: string;
  snapshots: ExecutionSetSnapshot[];
  ready: ExecutionSetSnapshot[];
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = useSidebarText();
  const name =
    snapshots.find((snapshot) => snapshot.id === id)?.name ??
    intl.formatMessage({ id: "worktree.set.choose" });
  return (
    <Select value={id} disabled={disabled} onValueChange={onSelect}>
      <SelectTrigger
        data-testid="draft-execution-set"
        aria-label={intl.formatMessage({ id: "worktree.set.choose" })}
        title={`${name} · ${text("executionSetSharedHint")}`}
        className="h-7 min-w-0 w-auto max-w-64 border-0 bg-transparent px-1 text-ui-sm"
      >
        <SelectValue>
          <span className="truncate">{name}</span>
        </SelectValue>
      </SelectTrigger>
      {/* 工作集与工作位置使用相同上方锚点，避免 item-aligned 菜单遮住当前选择。 */}
      <SelectContent
        position="popper"
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="max-w-[calc(100vw-2rem)]"
      >
        <p
          className="max-w-72 px-2 py-1.5 text-ui-sm text-foreground-subtle"
          data-testid="draft-execution-shared-files"
          title={text("executionSetSharedHint")}
        >
          {text("executionSet")} · {text("sharedFiles")}
        </p>
        {snapshots.map((snapshot) => (
          <SelectItem
            key={snapshot.id}
            value={snapshot.id}
            disabled={!ready.includes(snapshot)}
            title={snapshot.name}
          >
            {snapshot.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
