# 三个侧栏视图的任务自动命名

## 产品规则与所有者

- 「分组 / 项目 / 工作树」里的任务标题统一从 CLI SessionStore 的会话标题派生；分组名称和项目名称仍由原有所有者维护，视图不分别调用模型或保存自动标题。
- 首次实际用户输入按当前选择的模型生成核心动作和主要对象的简短名称，中文目标 8–16 字、英文 3–7 词，最多 24 个 Unicode 字符。输入只是命名素材，不能执行或回答；不提供工具。严格校验 JSON、非空标题、控制字符、长度和省略号，不把超长回复截成半句。
- 普通任务在首条真实用户消息落库（`turnNumber === 0`）后**立即并发启动**标题 sidecar，不再因 `providerRuntimeHeadersPort` 无条件延后到首轮 Turn 结束（请求级鉴权已按独立 `requestId` 与 `sessionScopeLane: "session_title"` 隔离）。收到结果后经现有 CAS、`SessionTitleUpdated`、`sessions-index` 和 `tasks-index` 同步所有视图。短输入保持可读原题；模型失败不阻塞用户任务，不抹除原题。标题 sidecar 与通用工作区辅助文本生成共享最低公开推理档位（如 `disabled/none` 被上游 400/422 拒绝时）的单次档位回退重试。
- 工作树创建已经成功总结的名称用于原分支，并作为可信的 prepared title seed 传给 runtime；seed 仅包含验证过的名称与原首发正文 SHA-256，不包含正文、不进入 RPC/Renderer，也不保存另一份 accepted 命名状态。实际首发落库时核验 digest，原子存储 title/source 后发同一标题事件；匹配 seed 不再调用第二次标题模型。失败默认分支名不冒充成功总结，标题仍走原 sidecar。
- SessionStore/core runtime 是标题写入唯一所有者。手动命名 `custom` 优先且保持 CAS：
  - 当用户未手动重命名（`titleSource !== "custom"`）且通过 `editUserQuery` / `conversation_rewind` 将会话回退到 0 条活跃可见用户消息后重发新的首条消息时，runtime 重置首轮标题门禁，先将该会话的回退标题即时同步为新首条消息（或匹配的 prepared seed）并发出 `SessionTitleUpdated`，再按新 `messageID` 重新并发启动 AI 概括标题。
  - 被撤销旧首条消息的在途标题请求通过核验“目标 `messageID` 是否仍为当前活跃分支（`selectActiveConversationBranch`）的首条可见真实用户消息”精确丢弃，绝不覆盖新首条消息或手动标题；父/子代理、恢复已有轮次、非 `interactive` 会话亦不能覆盖标题。同树分叉沿用既有命名及历史复制规则，改任务标题不改冻结 Git 分支。
- 不批量重写既有手动或历史标题，不新增 Agent、Host 或公开协议命令。桌面 continuous 与手机 replayable 使用同一 owner/event，通过既有订阅和冷恢复得到相同标题。

```mermaid
sequenceDiagram
    participant C as 首发 / 首条重编辑命令 owner
    participant N as 工作树名称总结
    participant R as Core runtime / SessionStore
    participant S as 标题 Sidecar（并发独立 lane）
    participant P as sessions-index / tasks-index
    participant V as 分组 / 项目 / 工作树视图
    opt 工作树创建总结成功
        C->>N: 冻结首发素材与模型选择
        N-->>C: 严格验证的短名称
        C->>R: prepared title seed（名称 + 首发 digest）
    end
    C->>R: 首条消息提交（或 rewind 回 0 轮后重发新首条）
    R->>R: 落库消息；非 custom 时同步初始标题 / 核对 seed
    R->>P: SessionTitleUpdated（first_input 或 seed generated）
    opt 无匹配 seed 且长度达标
        R->>S: 立即并发请求 AI 短标题（不等主 Turn 结束）
        S-->>R: 短标题（必要时自动回退不支持的 none 推理档位）
        R->>R: 核验 messageID 仍为活跃分支首条用户消息 + CAS 非 custom
        R->>P: SessionTitleUpdated（generated）
    end
    P-->>V: 同一标题投影；恢复读取同一事实
```

## 验收

1. 新建任务发送长中文、多行请求或英文输入后，主 Turn 仍在执行（甚至后续被取消）期间即可并发完成完整短题总结并更新侧栏；严格拒绝无效/超长/带工具结果，原正文保持完整；首档推理参数为 `none` 被拒绝的模型可自动回退至有效低档位完成概括。
2. 工作树只进行一次成功命名，任务题与原分支语义一致；数字冲突后缀只属于 Git 分支。
3. seed 正文不匹配、父会话、非 interactive 或 disabled 配置不能覆盖标题；无 seed 的普通任务继续自动命名。
4. 模型等待期间手动重命名或编辑首条消息，旧首条消息的迟到结果被活跃分支首条消息核验与 CAS 拒绝；在未手动重命名时，编辑重发后的新首条消息会立即更新回退标题并重新生成 AI 概括标题（短输入则同步为新短题）。
5. 分组和项目视图显示同一普通任务更新后的题目；工作树视图显示其任务更新后的题目。切换视图、重载和冷恢复不退回旧首发题目，分支名不变化。

## 验证记录（2026-10-10）

- 共享校验、工作树名称、可信 seed 和真实 core runtime 回归共 16 个测试通过；包括普通首发总结、工作树无重复调用、手动命名、首发编辑及迟到结果。
- 本地侧栏服务夹具 E2E 在 1280px / 390px 通过，覆盖三个视图、标题更新与重载、冻结分支及删除隔离。夹具模拟持久标题投影，不等同于已安装桌面程序或实体手机实机验收。
- 根目录及 CLI 的 typecheck / lint 通过，架构检查 baseline 0、新增 0。CLI Turbo 仍提示工作区 lockfile closure 缺失；检查退出码为 0，未修改无关锁文件。
- 改动所有者为 shared 命名校验与 CLI core 标题；bootstrap 只提供可信 seed，UI 复用既有投影。已安装桌面包未替换，本行为需重新构建更新后使用。
