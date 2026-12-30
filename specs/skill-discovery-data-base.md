# 用户技能发现、导入和同步的资料根

## 规则和边界

Host 个人技能写入配置指定资料根的 `.lcode/skills`。Agent 原本始终从系统主目录读取这组技能，导致自定义资料根下设置页已创建的技能无法使用。CLI 适配器的 `resolveDefaultSkillRoots` 统一负责决定默认目录，沿用配置适配器的 `dataBaseStoragePaths` 解析 `LCODE_DATA_BASE_DIR`。只读发现，不迁移、不合并配置、不改写旧目录。

- 完整的请求 `roots` 保持最高优先级。未显式传入时，用户级 LCode 目录依次采用 `homeDirectory`、环境指定资料根、系统主目录。显式资料根替换旧的 LCode 用户根，防止串用两个资料目录。
- `SkillRootResolutionOptions.env` 可注入运行环境。驻留会话与单次 list/inspect 都传入调用方使用的环境。未注入环境时使用进程环境。未设置或空白的资料根不生效。
- 用户级 `.agents/skills` 兼容目录与 `.lcode/skills` 都使用同一活动资料根。Host 通过既有 `resolveCliDataBaseDir` 解析这两个目录，包括 `setDataBaseDir()` 设置的 Host 资料根。保留 `~/` 显式扩展根、项目根、插件根和禁用默认根的行为及优先级。自定义 `userConfigPath` 只定位配置文件。
- 外部导入仅在用户手动发起时从系统主目录读取指定外部来源（例如 `.codex/skills`）。用户级目标为活动资料根的 `.lcode/skills`。工作区目标不变。
- 远端同步的本机候选、归档导出和目标端去重分别在各自活动资料根内查找两个用户技能目录。写入权限检查和导入只面向目标端的 `.lcode/skills`。不回退到另一资料根，不自动迁移或删除旧技能。

```mermaid
sequenceDiagram
    participant Host as 设置服务
    participant Disk as 用户资料根
    participant Port as 驻留端口或 list/inspect
    participant CLI as 技能适配器
    Host->>Disk: 查找个人技能或导出选中项
    Host->>Disk: 将创建、显式导入与同步内容写入 .lcode/skills
    Port->>CLI: 传递本次配置环境
    CLI->>CLI: 解析默认目录与显式覆盖
    CLI->>Disk: 发现并按需读取
    CLI-->>Port: 技能元数据或正文
```

## 验收

在临时目录中隔离系统主目录、资料根、另一个显式目录和工作区。验证新资料根的两组用户技能与项目技能可见，旧主目录中的两组技能都不进入自动发现和同步。验证适配器显式目录优先、注入环境优先和无覆盖的兼容路径。手动导入来源仍能找到，导入后 Host 立即发现。切换模拟目标资料根后验证同步去重、写入和旧目录不变。复核 Host 创建的用户自动技能可进入 Agent 提示，项目手动技能可读取且不自动注入。
