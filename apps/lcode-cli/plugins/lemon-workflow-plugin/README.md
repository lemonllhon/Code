# Lemon Workflow

Official built-in content plugin for LCode. It provides:

- `/verify draft|save|audit|run` for a project acceptance recipe. Only save updates project files. Only run requests live checks. Import the acceptance object through the checks button on a /goal prompt.
- `/recall <topic>` and `/catchup` for source-linked project history and a handoff.
- `/reframe` for a text-only task rewrite and `/prototype` for a bounded interaction experiment.
- `/benchmark` for paired, alternating measurements with a fixed workload.
- Built-in templates include read-only `arena` for comparing proposals, `deep-investigate` for mechanics, history or root cause, `review-diff` for evidence and coverage, and `plan-implement-verify` for disjoint work with a deterministic check.

- `/lemon`: starts a new dynamic workflow or resumes an explicitly selected resumable run.
- `ponytail`: minimal, code-first engineering guidance from Dietrich Gebert's Ponytail project.
- `caveman`: terse response guidance from Julius Brussee's Caveman project.
- `dynamic-workflows`: LCode workflow authoring and recovery guidance.
- `/insights` and `verifiable-delivery`: paired offline model evaluation, observed attempt cost estimates, and workspace file digests. Run the bundled `scripts/lcode-insights.mjs <semantic|cost|evidence> <input.json>` through the normal shell tool. No network or implicit model changes. Input formats are in the skill.

`/lemon` applies Ponytail selectively to workflow topology and to engineering actors that already
belong in the task. Caveman applies only to short user-visible progress and completion summaries;
structured actor results, evidence, errors, safety warnings, reports, and artifacts stay complete.
Neither skill creates a dedicated actor, proxy, engine, hook, or second workflow state owner.

The plugin has no MCP server or separate runtime. Workflow execution and persistence remain owned by
LCode's existing dynamic workflow runtime and run journal.

Ponytail and Caveman skill content is vendored under MIT. Their original license files are stored
beside the corresponding skills. LCode-specific command and workflow guidance follows the repository's
Apache-2.0 license.
