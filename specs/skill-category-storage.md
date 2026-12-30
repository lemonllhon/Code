# 技能分类与新建的 Host 存储

## 规则与边界

- 目标 Host 的 `ISkillsService` 是分类及手工创建的唯一写入口。复用原服务代理、用户作用域能力、发现、热更新与模式覆盖。UI 通过 `list` 取得分类 revision、自定义分类和当前可见技能的显式 categoryId。缺省分类由共享规则派生。分类不写入 CLI 技能配置、技能文件或插件包，不参与召回、授权和上下文生成。
- 分类清单单独存入目标 Host 资料根的 `.lcode/cli/skill-categories.json`。首次读取为空，revision 为 0。分类目录与用户级、插件级归属跨项目复用。归属键只存摘要，用户技能按发现路径、插件按完整插件 ID 与技能名、项目技能按 `workspaceIdentity?.trim() || workspacePath` 及相对发现路径区分。远端使用原连接对应服务，路径只用于 Host 文件操作。分类文件损坏时仍展示已发现技能，不返回可写分类状态，禁止静默覆盖。
- `updateCategories({workspacePath, workspaceIdentity?, expectedRevision, action})` 在原私有配置文件锁内读取最新状态，采用严格的共享 schema。仅接受 create、rename、delete、assign 和 createSkill。确认后返回新 revision 和操作涉及的 categoryId、skillId。并发写入和重试使用相同的前置 revision，过时请求报 `skillCategories.stale`，只刷新，不自动重放。分类重名报 `skillCategories.duplicate`，技能目录冲突报 `skillCategories.exists`。禁止改名、删除内置类。删除自定义类时解除全部对应覆盖，不动技能。assign 使用当前目标重新发现的技能 ID，null 清除显式覆盖。移除技能时清理对应覆盖。
- 手工创建只支持具备能力的用户级和当前工作区的 `.lcode/skills/<name>/SKILL.md`。遵循共享名称与目录发现策略，校验必填单行描述和非空正文，拒绝保留设备名、不可发现目录与把可写根引到范围外的链接。不得覆盖现有目录或技能。固定生成 YAML 头部，手动模式使用 `disable-model-invocation: true`，不改已有使用模式配置。Agent 读取上限为 100000 UTF-8 字节，超限不静默截断创建。
- 新建时可以选已有类、无覆盖或同时新建自定义类。新分类和归属在同一份配置变更里提交。技能文件与偏好文件在不同目录，不能跨文件系统事务。检查和写入在同一分类锁范围内完成。正常失败时只回收本次占用的空目录与未被别人修改的本次文件。进程异常退出后仍由原技能发现以文件为准，未完成的归属可以通过已有技能改类恢复。

- 当工作区本身、路径别名或指向对方技能根的链接导致用户级与项目级目录重合时，既有技能仍沿用工作区优先展示。无法按选定范围隔离的新建动作返回 `skillCategories.sharedRoot`，不写入技能和自定义分类。没有技能目录时按已有父目录的真实路径判断，普通工作区别名仍能创建。

## 状态与时序

```mermaid
sequenceDiagram
    participant UI as 桌面或 Web 设置
    participant S as 目标 Host SkillsService
    participant F as 技能根与分类文件
    UI->>S: list(工作区)
    S->>F: 发现技能和读取个人偏好
    S-->>UI: 归属覆盖、分类状态及监听目录
    UI->>S: updateCategories(目标、revision、动作)
    S->>F: 文件锁内校验 revision 与目标
    opt 创建技能
        S->>F: 排他创建目录和技能文件
    end
    S->>F: 原子持久化新分类状态
    S-->>UI: 新 revision 或明确错误
    UI->>S: 原监听和操作刷新只读重查
```

设置变更沿用原文件监听和刷新广播。桌面连续、手机可回放的会话传输和 owner/lease 不变。已有会话字节与历史工具调用不因分类变化重写。

## 验收

- 在独立资料根验证跨服务实例持久化、并发 revision 冲突、同名不同来源、插件升级、远端同路径不同身份、内置和自定义分类、改名和删除。
- 手工创建覆盖真实技能发现、模式、特殊字符、同名抢占、受限作用域、目录逃逸、损坏偏好和不覆盖用户文件。若同路径留存的既有模式配置会改变请求的调用方式，拒绝创建，保留配置。检查无权限或失败时不会创建分类与丢失已有内容。
- 通过原 CLI 技能适配器核对创建的文件可发现、可加载，手动技能不加入自动目录。
