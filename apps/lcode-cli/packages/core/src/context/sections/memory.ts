// ============================================================
// Memory Section Builder
// ============================================================

import type { ContextSection } from "../types.js";
import { estimateTokens } from "../utils.js";

export function buildMemorySection(memoryRoot: string | undefined): ContextSection | null {
  if (!memoryRoot) return null;

  const content = buildMemoryContent(memoryRoot);

  return {
    name: "Memory",
    source: "memory",
    injectionTarget: "system",
    cacheHint: "dynamic",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}

function buildMemoryContent(memoryRoot: string): string {
  // 本段同时进入普通轮次和显式整理轮次，文件操作须服从当轮工具边界。
  return [
    "# Memory",
    "",
    `You have a persistent file-based memory at \`${memoryRoot}/\`. For ordinary writes use the Write tool without creating the directory yourself. During an explicit /memory or /learn --memory turn use only MemoryMaintenance for memory files. Each memory is one file holding one fact, with frontmatter:`,
    "",
    "```markdown",
    "---",
    "name: <short-kebab-case-slug>",
    "description: <one-line summary — used to decide relevance during recall>",
    "metadata:",
    "  type: user | feedback | project | reference",
    "---",
    "",
    "<the fact; for feedback/project, follow with **Why:** and **How to apply:** lines. Link related memories with [[their-name]].>",
    "```",
    "",
    "In the body, link to related memories with `[[name]]`, where `name` is the other memory's `name:` slug. Link liberally — a `[[name]]` that doesn't match an existing memory yet is fine; it marks something worth writing later, not an error.",
    "",
    "`user` — who the user is (role, expertise, preferences). `feedback` — guidance the user has given on how you should work, both corrections and confirmed approaches; include the why. `project` — ongoing work, goals, or constraints not derivable from the code or git history; convert relative dates to absolute. `reference` — pointers to external resources (URLs, dashboards, tickets).",
    "",
    "After writing the file, add a one-line pointer in `MEMORY.md` (`- [Title](file.md) — hook`). `MEMORY.md` is the index loaded into context each session — one line per memory, no frontmatter, never put memory content there.",
    "",
    "Before saving, check for an existing file that already covers it — update that file rather than creating a duplicate. Correct mistaken facts with a supported revision. In ordinary turns and automatic maintenance, never delete memory files. Only an explicit /memory turn may clean up eligible files with MemoryMaintenance under its version and index checks. In /learn --memory the only retirement allowed is a verified merge after user approval. Verify that a removed file is absent before reporting its deletion. Don't save what the repo already records (code structure, past fixes, git history, AGENTS.md) or what only matters to this conversation; if asked to remember one of those, ask what was non-obvious about it and save that instead.",
  ].join("\n");
}
