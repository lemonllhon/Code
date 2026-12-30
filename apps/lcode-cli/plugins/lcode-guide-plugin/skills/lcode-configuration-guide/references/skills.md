# 技能配置与排障

一个技能是目录和 `SKILL.md`。例如将以下内容放到
`.lcode/skills/project-review/SKILL.md`：

```markdown
---
name: project-review
description: Review this project's changes when the user requests a code review, using the repository's actual checks.
---

读取适用的 AGENTS.md，确认用户指定的比较范围，审查变更并执行对应检查。
报告发现与验证结果；只有用户授权修改时才实施修复。
```

`name` 和 `description` 帮助发现与选择；body 在加载时提供步骤。引用文件用相对链接，
将长篇专题放进 `references/` 并从入口明确指向，不要求每个任务读取所有材料。
技能本身不新增工具、权限、进程或可执行 MCP server。写了“使用某工具”也不会安装工具。

默认扫描 User `.lcode/skills/`、`.agents/skills/`，再扫描项目当前目录到 worktree 根
的对应目录，之后加入插件根；显式 `skills.roots` 在默认根之前。同名安装项按真实文件
路径保留，不能照旧指南宣称“同名只发现一个”。按裸名称加载时采用当前同名裁决策略。
插件技能优先使用限定名，并核对实际来源。

自动使用（`auto`）在默认目录中提供名称和简短说明。专项任务找不到匹配项时，使用
`Skill({query: "关键词"})` 搜索按需使用（`on-demand`）的名称、用途和分类，再以
`Skill({skill: "插件名:技能名"})` 加载匹配项。搜索结果不属于已加载的指令。
仅手动（`manual`）不参与 AI 搜索，由用户通过 `/`、`$` 或技能链接明确召回。
停用（`disabled`）从目录移除并拒绝加载。新建和模式更改在下一轮对话生效，已经加载的正文仍留在历史中。

检查 CLI 配置 `skills[SKILL.md 绝对路径].mode`。路径覆盖和旧 `enable` 优先于文件声明。
未覆盖时，文件头的 `disable-model-invocation: true` 表示仅手动，其次 `lcode-usage-mode: on-demand`
表示按需，未声明时为自动。

诊断时区分三层：

- **未发现**：目录不在根列表、文件名/格式错误、缺少名称/描述、读文件失败，或
  `features.skill` / `skills.enabled` 关闭。先修发现证据。
- **发现但不可选/未加载**：检查文件路径对应的模式或旧 `enable: false` override、当前上下文
  的技能列表与描述是否匹配任务。技能安装项的 UI 身份是路径，不只是目录名。
- **已加载但任务失败**：先查技能引用的文件、可用工具和平台能力。不要把工具不存在、
  服务离线或权限失败都归为技能加载失败。

现有 CLI 支持 `lcode skills list --json` 与 `lcode skills inspect <name> --json`。
在目标 Host 执行，并核对输出的 path/qualified name；不要把桌面本机 inspect 结果冒充
远端结果。停用/移除插件后，其技能也不再可用；修复后需要验证实际会话的技能枚举和
加载，不能只报告文件存在。

维护依据：`adapters/src/skills/{roots,index,frontmatter}.ts`，
`bootstrap/src/skills.ts`，`cli/src/skills-command.ts`。
