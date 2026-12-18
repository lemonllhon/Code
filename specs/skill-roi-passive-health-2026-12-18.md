# Skill ROI, Zero-Token Passive Model Health, and 30-Day Idle MCP Governance Spec (`U06`)

> Source pin: plugins `page-skill-usage@0.2.0` (`9d39174b6`), `modellens@0.2.0` (`918d16cda`) + Magpie `bb10a99a2`, `3591b1766`.
> Hard User Exclusion: **Zero model intelligence / IQ / anti-degradation / fingerprint / pelican bench checks anywhere.**

## 1. Goals & Ownership

1. **Native Skill ROI Manager**:
   - Read-only aggregation from LCode's own local SQLite session store (`<dataRoot>/cli/db/db.sqlite`, `part` table, 30-day window) — zero external JSONL scanning, zero new background daemons.
   - Distinguishes explicit `Skill` tool invocations (`explicit`) from inferred `Read .../SKILL.md` or read-only shell reads (`inferred`).
   - Estimates per-skill system-prompt token overhead for `auto` skills using LCode's CJK-aware `estimateTokens` (`manual` and `disabled` skills contribute `0` resident system-prompt tokens).
   - Surfaces total `auto` prompt token overhead and 30-day zero-use `auto` skills in `SkillsSection` with a 1-click action to switch idle `auto` skills to `manual`.
2. **Zero-Token Passive Model Health Badges**:
   - Strictly passive: derived ONLY from real past requests in `usageStatsService.getProviderUsageSnapshot({ range: "24h", limit: 100 })` (on-demand 60s cache when opening the model picker, zero polling) and active account cooldown state (`ProviderAccountView`).
   - Status levels: `healthy`, `degraded`, `unhealthy`, `unknown`. When `unknown` (no recent calls and no active cooldown), **renders nothing** to keep the model picker quiet.
   - Zero active network probing, zero token burn, zero model IQ / benchmark tests.
3. **30-Day Idle MCP Governance**:
   - Read-only aggregation from LCode's own `tool_usage` SQLite table (`tool_name LIKE 'mcp__%'`) combined with a local `mcp-seen.json` first-seen watermark so freshly added MCP servers are never falsely flagged as 30-day idle.
   - Flags ONLY enabled local MCP servers whose `max(lastCalledAt, firstSeenAt)` is older than 30 days.
   - Surfaces a single compact banner in `McpSettingsSection` when idle servers exist, offering a reversible 1-click disable action (retaining configuration).

## 2. State Ownership & Boundaries

```mermaid
flowchart LR
  SQLite["cli/db/db.sqlite (read-only)"] --> Ledger["extensionUsageLedger (Host)"]
  Seen["mcp-seen.json (first-seen watermark)"] --> Ledger
  Ledger --> SkillsSvc["SkillsService.list -> SkillSummary.roi"]
  Ledger --> McpSvc["McpSyncService.getIdleGovernance"]
  UsageSvc["IUsageStatsService (24h snapshot)"] --> HealthCache["passiveModelHealthCache (UI, 60s TTL)"]
  SkillsSvc --> SkillsUI["SkillsSection + SkillRoiBanner"]
  McpSvc --> McpUI["McpSettingsSection + McpIdleBanner"]
  HealthCache --> ModelPicker["ProviderQuotaBadge / ModelSelect"]
```

## 3. Acceptance Scenarios

1. `extractSkillSignalsFromToolCall` separates explicit `Skill` invocations from inferred `Read .../SKILL.md` and read-only `cat/head/tail/sed -n` reads, while ignoring write/redirection commands.
2. `estimateSkillPromptTokens` returns positive CJK-aware tokens for `auto` skills and `0` for `manual`/`disabled` skills.
3. `derivePassiveModelHealth` returns `"unknown"` when a model has no recent calls and no cooldown, `"healthy"` for normal traffic, `"degraded"` on rate limits or active cooldown, and `"unhealthy"` on >=50% errors or >=3 consecutive failures — with zero outbound probes.
4. `evaluateIdleMcpServers` excludes disabled servers and newly seen servers (`< 30d`), and flags enabled servers idle for `>= 30d` using `max(lastCalledAt, firstSeenAt)`.
5. `extensionUsageLedger` reads real SQLite `part` and `tool_usage` tables in read-only mode without mutating the database, and degrades gracefully when the DB file is absent.
