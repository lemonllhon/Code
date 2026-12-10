import { useEffect, useState } from "react";
import { useSidebarOrganization } from "./useSidebarOrganization.js";
import { readSidebarPurposeSectionPreferences } from "@/features/sidebar/model/sidebarPurposeSectionPreferences.js";
import { readGroupedTaskCollapsedGroupIds } from "@/features/sidebar/model/groupedTaskExpansionPreference.js";
import {
  persistSidebarTaskPreferences,
  readSidebarTaskPreferences,
} from "@/features/sidebar/model/sidebarTaskPreferences.js";
function readExpansion(): Record<string, boolean> {
  try {
    const saved = localStorage.getItem("lcode-sidebar-tree-expansion-v1");
    if (saved) {
      const parsed: unknown = JSON.parse(saved);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return Object.fromEntries(
          Object.entries(parsed).filter(([, value]) => typeof value === "boolean"),
        );
    }
    const old = readSidebarPurposeSectionPreferences();
    return {
      projects: old.projectsExpanded,
      chats: old.conversationsExpanded,
      ...Object.fromEntries(
        [...readGroupedTaskCollapsedGroupIds()].map((id) => [`legacy:local:${id}`, false]),
      ),
    };
  } catch {
    return {};
  }
}
export function useSidebarTreePreferences() {
  const organization = useSidebarOrganization()!;
  const [expanded, setExpanded] = useState(readExpansion);
  const isOpen = (id: string) => expanded[id] ?? id !== "archived";
  const toggle = (id: string) =>
    setExpanded((current) => ({ ...current, [id]: !(current[id] ?? id !== "archived") }));
  const setExpandedFor = (keys: readonly string[], value: boolean | null) =>
    setExpanded((current) => {
      const next = { ...current };
      for (const key of keys) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      return next;
    });
  useEffect(() => {
    try {
      localStorage.setItem("lcode-sidebar-tree-expansion-v1", JSON.stringify(expanded));
    } catch {
      /* 展开偏好不影响 owner 的组织事务。 */
    }
  }, [expanded]);
  const [sortBy, setSortPreference] = useState(() => readSidebarTaskPreferences().sortBy);
  const setSortBy = (value: "created" | "updated") => {
    // 未收到组织快照时，空数组不能证明没有手动顺序。
    if (!organization.writable) return;
    if (organization.unconfirmed) {
      organization.showDialog(organization.unconfirmed.dialog);
      return;
    }
    // 手动会话顺序由 Host 保存。确认清除后再写入本端时间偏好，重试沿用原选择。
    if (organization.snapshot.rootOrders.some((ref) => ref.kind === "task")) {
      void organization.run([{ type: "reorderRoot", kind: "task", entries: [] }], {
        onApplied: () => setSortPreference(value),
      });
    } else setSortPreference(value);
  };
  const [dates, setDates] = useState(
    () => readSidebarTaskPreferences().organizeBy === "chronological",
  );
  const [focus, setFocus] = useState(() => readSidebarTaskPreferences().focus);
  useEffect(
    () =>
      persistSidebarTaskPreferences({
        sortBy,
        organizeBy: dates ? "chronological" : "project",
        focus,
      }),
    [sortBy, dates, focus],
  );
  return {
    isOpen,
    toggle,
    setExpanded,
    setExpandedFor,
    sortBy,
    setSortBy,
    dates,
    setDates,
    focus,
    setFocus,
  };
}
