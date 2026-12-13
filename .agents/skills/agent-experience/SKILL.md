---
name: agent-experience
description: Design and refine model-facing tool schemas, descriptions, output distillers, deferred ToolSearch groups, and skills in LCode so capabilities are discoverable, preserve KV-Cache prefixes, and minimize context window token waste. Use whenever adding or modifying a ToolEntry, system prompt section, or runtime skill.
---

# Agent Experience & Tool Schema Hygiene

Optimize what the LLM sees across `apps/lcode-cli/packages/contracts/src/tools/` and `apps/lcode-cli/packages/core/src/{tool,context}/`.

## 1. Progressive Context & KV-Cache Prefix Stability

- **Start with minimal context:** Keep high-frequency core tools directly visible; place specialized or multi-tool suites behind `ToolSearch` capability groups or on-demand `Skill` loading so ordinary coding turns pay zero schema tokens for unused domains.
- **Protect the KV-Cache prefix:** Any mid-session mutation to system-prompt blocks or the ordered `tools` JSON Schema array invalidates upstream provider KV caches from the point of divergence. Keep stable instructions fixed at the prefix and inject dynamic per-turn facts (`project_directory_rules`, memory recall) via locked turn-local overlays.

## 2. Single-Home Tool Definitions

- **Say each fact once:** Put a single tool's usage rules in that tool's `description`, and parameter-specific defaults/bounds/pairing rules on that parameter's `.describe(...)`—never duplicate tool rules across both system-prompt sections and tool schemas.
- **Describe observable behavior, not internal plumbing:** State what the tool accepts, does, and returns; omit internal adapter names, telemetry plumbing, or output tags the model will immediately see in the returned result.
- **Delete obvious constraints:** Omit generic truisms the model already knows or learns from structured errors (e.g., "reading a nonexistent file fails").

## 3. Bounded, High-Locality Tool Outputs

- Enforce explicit `resultBudget` (`maxInlineBytes`, `maxModelBytes`) and UTF-8 codepoint-safe windowing on every tool output.
- Include bounded adjacent locality (such as match-centered line windows in `Grep`, declaration ranges in `Outline`/`LSP`, and `cursor`/`nextCursor`/`hasMore` in `TaskOutput`) with a deterministic retrieval path for full details.
- Detach retained excerpts from `>= 64 KiB` transient strings via `unpinV8SlicedString` so V8 `SlicedString` pointers never pin multi-MB buffers in session history.

## 4. Verify Token & Behavioral Impact

- Compare serialized first-turn prompt + tool-schema byte/token size before and after every tool-definition edit; saving prompt tokens is only a win if it does not cause extra round-trip guesses or tool errors.
