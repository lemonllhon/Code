# 长会话后续执行可靠性

## 产品规则与边界

本轮复核已有历史来源提示、系统凭证 pending 结算与冷恢复压缩窗口。已有行为继续由原所有者负责；不修改生产会话、记忆、凭证、模型选择、发布版本或工作树。

1. 历史助手回复不是当前记忆召回或工具证据。2026-11-19 扩展为[历史助手来源隔离与重复抑制](historical-assistant-contamination.md)：覆盖结构化正文及同轮已完成工具步骤，保留原始历史与协议/签名/用户证据；精确重复与有界无损差异引用减少正文重复，当前未完成续接保持原样。旧版仅处理最新真实用户之前纯字符串的局限不再作为当前产品边界。规则不依赖模型名或身份词，也不保证所有真实模型不复述。
2. 系统凭证 guard 区分 `git-account-system-credential-busy`（活跃 pending）和 `git-account-system-credential-blocked`（明确 reject）。忙碌提示等待原操作结束；拒绝提示修复系统凭证并显式重选。已释放/失效 owner 不冒充坏密码。原 Host owner、profile CAS、精确 attemptId 及拒绝保留规则不变；同时存在 reject/pending 时 reject 优先。
3. Git bind 的 revision 冲突只说明快照或绑定状态发生冲突，应重新 inspect；不能断言账号不可重选。只读 ls-remote 成功不能证明推送权限，任何失败不得自动改绑或重试写入。
4. 输出文件存在不等于输出超限。完整小 stdout/stderr 直接呈现；只有确实截断的 stdout 才使用保存文件预览。stderr 保留原 serializer 总预算，失败码不能因归档丢失；结构化/媒体/后台输出行为不变。
5. 保留 Shell 本身的末条命令及显式恢复语义。新增只读发布核对入口 `pnpm verify:release-state -- --tag=vX.Y.Z`，复用 `verifyReleaseVersion`、`verifyReleaseInputs`：逐项验证 HEAD、受检提交中的 package 版本、tag 对象类型/解引用和发布输入，输出 JSON 阶段结果。每个 Git 检查通过 argv 独立调用，非零不得被后续成功覆盖；依赖失败的阶段标为 skipped，整体失败。默认核对 HEAD；tag 可选，传入时必须为匹配版本的 annotated tag 且指向同一 HEAD。不创建/更改 commit、tag、index，不 fetch/push/build，不读工作区版本冒充提交版本。
6. 压缩复用持久化窗口和 usage 校准；冷恢复后连续短输入不得再次展开旧原文前缀。先用自动压缩回归查证，不能仅凭日志中同一尾部哈希断言完整请求重复。通过则不新增缓存/队列或改写既有所有者。

7. 分支已前进时，显式带 `--tag-only --tag=vX.Y.Z` 查询已打 tag 的版本。发布核对器读取 Git 的本地附注 tag 引用，固定 tag 对象及其提交，再将该提交传给版本与发布输入校验器。成功结算前重新读取 tag 引用，发现变化返回失败。默认核对需要 tag 指向当前 HEAD 时，错误提示包含两个提交和历史模式命令。

8. 运行中收到真实用户的引导时，后续模型请求按最新指示更新受影响的目标、范围和待执行步骤。已经消耗的步骤按历史事实处理。执行新的对外写入前核对实际目标和授权范围。只有当前指示明确要求额外目标时才追加该目标。规则附在原有真实用户引导的请求投影中，沿用已接收正文、工具结果顺序、工具审批和 Runtime 的消费边界。协调者消息、其他会话消息和后台通知沿各自的来源约束。

## 所有者与事件顺序

```mermaid
sequenceDiagram
  participant H as Canonical history / SessionStore
  participant P as Request projection
  participant M as Provider
  H->>P: 可信来源及最新真实用户位置
  P->>P: 派生历史标记及精确段落折叠
  Note over H,P: 按原模型步骤边界消费引导，附加当前目标与下一步核对提示
  P->>M: 请求视图（无回写）
  participant G as Host credential guard
  participant C as Git command helper
  C->>G: 申请凭证，profile CAS 创建 pending
  G-->>C: 凭证与 attemptId / busy / blocked
  C->>G: 原操作 approve/reject/release
  G->>G: 仅结算精确 receipt；reject 持续生效
```

Desktop continuous 与 mobile replayable 均消费原会话事实，本轮没有新增 UI 状态或交付链路。发布核对只有本次运行的本地报告，没有持久任务状态。

## 验收

- 多轮重复纯文本、冷恢复再投影幂等，来源映射和 cache anchor 不漂移；用户/工具/签名/媒体/代码与当前轮完整保留。
- 并发 pending 返回 busy、reject 返回 blocked；busy 结束后可读，迟到结算不能释放新 receipt。运行原真实 Git helper 生命周期回归。
- 已归档的几十字节成功/失败输出没有“Output too large”或空预览；真正大输出仍限额且可定位全文。
- 临时 Git 仓库验证 annotated tag 成功、lightweight/错误目标/版本不符/无 tag 失败；中间 argv 失败后后续阶段不得覆盖其失败，index/worktree 不变。
- 用版本和材料已变化的后续提交验证历史 tag 仍按原提交核对。独立校验缺少 tag、非法 tag、轻量 tag 和版本不符，同时确认默认 HEAD 核对拒绝旧 tag。
- 模型请求投影覆盖工具结果后到达的真实引导、后续用户输入和两种 provider role 形态。核对引导正文及记录未被回写，协调者、其他会话和后台通知各用原提示。实际模型能否遵循指示另用运行样本判断。
- 运行压缩入口、定向 Git 与发布脚本回归、根和 CLI typecheck/lint、架构检查；报告未运行的实机和模型验证。

## 本轮验证结果

- Node 24.21.0、pnpm 10.34.6；开工 freshness 在线检查通过，初始工作区干净。
- `node scripts/test-context-compression.mjs`：198/198。包含新增请求投影与输出归档回归，以及拆分后的冷恢复/三轮压缩/连续短输入和 usage 校准场景；短输入未再次展开归档前缀，因此没有改动压缩所有者或增加缓存。
- `node --import tsx --test packages/services/src/git-management/*.test.ts packages/provider-node/src/git-credential-helper.test.ts`：83/83。真实 helper 子进程区分 busy/blocked，现有精确 receipt、原生 Git 网络生命周期测试保持通过。
- 发布输入、GitHub release、Actions environment 三个脚本文件：88/88。第一次因 package.json 的清单哈希过期失败 2 项；现有生成器重建后，仅 inventory 中该哈希变化，重跑全通过，未改变材料缺口基线。
- CLI 历史/输出/Git/冷恢复定向集合：25/25，与上面部分集合重叠，不相加。PowerShell 回归通过，包含 Windows 原生 PowerShell 7 与 5.1 的退出码、显式恢复、cwd 和取消行为；没有修改末条命令语义。
- 根 `pnpm typecheck` / `pnpm lint`、CLI `typecheck`（27 任务）/ `lint`（14 任务）通过；6 个新增或修改的 CLI 测试文件另经严格类型检查通过。CLI 保留 registry 和后台压缩测试的两条既有 warning，无新增 warning/error。
- 定向格式、whitespace、Bash registry 检查通过。架构 0 baseline / 0 new；图谱 128 个唯一节点、191 条关系端点/rank 及三个受影响节点的源码 seed 校验通过。
- 只读入口还核对了修改前的当前发行 HEAD、v3.25.9 annotated tag 与 3,078 项输入。此结果属于已提交发行对象，不代表本次尚未发布的代码已包含在该版本内。
- 本轮没有真实供应商模型输出对照、桌面/手机 UI、macOS/Linux 原生实机或新安装包验证。签名 reasoning、工具调用和原生窗口没有为了去重而改写；不能据本地投影断言所有模型的重复表述已消失。修复须随 Agent 代码部署后生效。
