import { Checkbox } from "@/components/ui/checkbox.js";
import { sidebarEntryKey, type SidebarEntryRef } from "@lcode/shared";
import type { SidebarCatalogItem } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { SidebarMemberLabel } from "./SidebarMemberLabel.js";
import { useSidebarText } from "./sidebarText.js";

export function SidebarOrganizationMemberOptions({
  items,
  selected,
  existingMembers,
  enabledTargets,
  frozen,
  originTitle,
  onSelect,
}: {
  items: SidebarCatalogItem[];
  selected: ReadonlySet<string>;
  existingMembers?: ReadonlySet<string>;
  enabledTargets?: ReadonlySet<string>;
  frozen: boolean;
  originTitle(entry: SidebarEntryRef): string | undefined;
  onSelect(entry: SidebarEntryRef): void;
}) {
  const text = useSidebarText();
  return items.map((item) => {
    const key = sidebarEntryKey(item.ref);
    const checked = selected.has(key);
    const isDisabled = frozen || (enabledTargets !== undefined && !enabledTargets.has(key));
    return (
      <label
        key={key}
        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-ui-base transition-colors ${
          isDisabled ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-menu-hover"
        }`}
      >
        <Checkbox
          checked={checked}
          disabled={isDisabled}
          onCheckedChange={() => onSelect(item.ref)}
        />
        <SidebarMemberLabel
          item={item}
          fromSection={enabledTargets ? undefined : originTitle(item.ref)}
        />
        {existingMembers?.has(key) ? (
          <span className="text-ui-sm text-foreground-subtle">{text("alreadyInSection")}</span>
        ) : null}
      </label>
    );
  });
}

export function SidebarOrganizationMemberPreview({
  entries,
  catalog,
  originTitle,
}: {
  entries: SidebarEntryRef[];
  catalog: SidebarCatalogItem[];
  originTitle(entry: SidebarEntryRef): string | undefined;
}) {
  const text = useSidebarText();
  const labels = new Map(catalog.map(({ ref, label }) => [sidebarEntryKey(ref), label]));
  return (
    <div className="space-y-1 text-ui-sm text-foreground-subtle">
      <p>
        {text("selected")} {entries.length}
      </p>
      <ul className="max-h-24 space-y-1 overflow-y-auto" data-testid="sidebar-member-selection">
        {entries.map((entry) => {
          const key = sidebarEntryKey(entry);
          const from = originTitle(entry);
          return (
            <li key={key} className="flex flex-wrap gap-x-1">
              <span>{labels.get(key) ?? key}</span>
              {from ? (
                <span>
                  · {text("fromSection")} {from}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {entries.length > 1 ? <p>{text("selectedHint")}</p> : null}
    </div>
  );
}
