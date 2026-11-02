---
name: upstream-absorption
description: Review or update Magpie and plugins upstreams and adapt their improvements to zcode-full with source pins, ownership boundaries, regression evidence, reproducible artifacts, and scoped commits. Use for upstream pull, comparison, absorption, and upgrade requests; preserve pull-only and analysis-only scope.
---

# Magpie / plugins 上游吸收

把上游变化变成 zcode-full 自己可维护、可验证的能力。以当前检出的源码和根 AGENTS.md 为准，不把历史版本、一次性特例或上游默认行为当作当前事实。

## 先确定本次交付

| 用户意图             | 执行范围                                                           |
| -------------------- | ------------------------------------------------------------------ |
| 拉取、检查是否更新   | 保护本地改动，获取远端事实并在可快进时更新上游检出，输出范围与摘要 |
| 分析、罗列吸收建议   | 加上完整增量审阅、兼容分析、候选处置与优先级，不修改产品实现       |
| 升级、吸收、直接实施 | 在已授权范围内完成 spec、回归、实现、生成物、验证和自动 commit     |
| 本地故障或 CI 修复   | 先定位当前证据；只有与上游相关时才进入上游审阅，不扩大成无关升级   |

用户已有授权继续有效，不为既定实施范围重复请求许可。新增付费路径、生产账号操作、发布等动作按实际任务授权判断；“最大化吸收”不扩大这些权限。

## 执行入口

1. 阅读[执行标准](references/standard.md)。先做基线与范围记录，再读与本次候选相关的源码和既有 spec。
2. 从[轮次模板](references/round-template.md)创建或更新本轮记录，记录两个上游的审阅区间、实际 package pins、所有候选的处置和证据。不要用模板中的待记录项冒充已完成结果。
3. 对每项上游改进判断其在 zcode-full 的落点：直接升级、协议适配、公共机制、产品交互、性能优化、已实现、暂缓或不采用。完整审阅不能仅凭 commit 标题或版本号。
4. 实施阶段沿用[架构治理](../architecture-governance/SKILL.md)，先更新行为 spec，再补可观察的失败回归，然后实现。共享问题由原公共 owner 修复，供应商差异收敛在现有 adapter / driver 边界。
5. 按标准的适用矩阵验证。插件 pin、兼容补丁、共享 DTO 或 Worker 依赖变化后，同步生成物与声明；提交快照必须能够重现，不能借用工作区的未提交依赖。
6. 完成已授权范围后，按根指令自动创建功能级 commit。报告实际结果、未完成项和真实厂商验证范围；不自动推送或发布。

## 不能跳过的判断

- 上游已拉取、已审阅、已吸收、已验证、已提交是不同事实，分别记录。
- 每轮同时找供应商修复、公共机制与产品体验收益；被上游修复的本地补丁应收敛或删除，不能只增加分支。
- 目录、额度、登录、推理、工具回合和冷恢复分别验收。模型能列出或探测收到 finish，不代表正式调用成功。
- 不透明 reasoning、凭据代次、预留债务、单次派发、workspaceIdentity 与 Host 归属遵守本仓库契约。
- 只有用户明确授权并且实际完成的线上调用才记为真实厂商验证；夹具、构建与安装包验证分别报告。

标准和模板都以本技能目录为相对根解析。运行命令默认位于仓库根；相邻上游路径先解析确认，不把个人目录写入记录。
