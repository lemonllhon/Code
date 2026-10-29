# Git 自动备份分块序列化

## 问题与边界

Git 快照允许读取 256 MiB，但文件 Base64 会扩大到约 341 MiB，加密后的 Base64 又会扩大到约 455 MiB。旧实现分别在 canonical 指纹、明文加密和密文封装时对这些大字符串调用 `JSON.stringify`。Electron 41 的 V8 快速 JSON 路径可能因此触发不可捕获的 `Zone Allocation failed`，使启动时到期的自动备份反复终止 Host。

使用真实 capture / crypto 代码和 Electron 41.10.7 已复现：201 MiB 模拟 Git 文件在 canonical 指纹处崩溃，152 MiB 文件在加密封装处崩溃。这证明实现存在缺陷；用户原工作区未随 profile 提供，不能据此声称已测得原文件大小。

## 产品规则与兼容性

- 保持 V8 默认快速 JSON 路径，不增加禁用参数，不改全局 `JSON.stringify`。
- 保持现有 256 MiB / 100,000 文件上限、自动启停、执行锁、调度时机和失败语义。
- 对备份 JSON 字符串分块转义，每次原生 `JSON.stringify` 最多处理 64 Ki 个 UTF-16 code unit，不能切断代理对；普通 JSON 的转义、数组顺序和 canonical 键排序保持兼容。
- canonical 内容直接分块更新 SHA-256；加密明文直接分块进入 AES-GCM；密文按三字节边界编码 Base64，直接写入最终归档 Buffer。不得先生成完整明文 JSON 或完整密文 Base64 字符串。
- 保持 v2 envelope、AAD、密钥包装和归档内容不变。新归档可由旧读取逻辑认证解密，已有 checkpoint 指纹继续有效，旧包可以导入和恢复。
- 归档摘要直接计算原始字节，避免为哈希额外解码整份归档。离线包导出沿用字符串接口，但使用同一分块转义器，避免再次对整个 archive 字符串调用原生序列化。
- 归档字节仍按当前对象存储接口整体提供；本期不新增备份格式、持久化状态、RPC、网络重试或调度队列。

## 所有者与事件顺序

GitBackupService / backup engine 继续持有唯一配置、执行权和 checkpoint。domain 只负责确定性 JSON 分块，adapter 负责摘要和加密 IO。Host-only digest port 接受文本分块或原始字节；对 Renderer 的契约不变。

```mermaid
sequenceDiagram
  participant H as GitBackupService
  participant L as Profile 执行锁
  participant S as Git source
  participant E as Backup engine
  participant C as Crypto adapter
  participant D as 对象存储
  H->>L: 到期后申请执行权
  H->>S: 捕获边界内的 Git 快照
  H->>E: 同一快照与 operation ID
  E->>E: canonical 分块 → 增量 SHA-256
  E->>C: 快照 → JSON 分块 → AES-GCM
  C->>C: 密文块 → Base64 块 → v2 Buffer
  E->>D: archive 写入后最后写 manifest
  E->>L: 成功后提交原有 checkpoint / 调度结果
```

幂等 key、未完成 capture 的 staging 重用和 manifest 最后提交保持原顺序。Desktop continuous 与手机 replayable 通过原 RPC 读取同一 Host 的状态，不修改消息传输语义。

## 验收

1. 分块结果与原 JSON / canonical 算法逐字节相同，包含控制字符、引号、反斜杠、Unicode、跨分块代理对、孤立代理项及 undefined 数组项。
2. 分块增量哈希与历史完整 canonical 文本哈希一致；读取旧 checkpoint 可以跳过未变化内容。
3. v2 封装可被历史 JSON.parse + RSA-OAEP + AES-GCM 读取代码解密；密文块长度除以 3 的余数均覆盖，篡改仍拒绝。
4. 在明确开启快速 JSON 路径的真实 Electron Utility 中，201 MiB Git 文件由启动时自动调度完成，Host 正常退出，manifest 最后写入；随后重启不重复上传，旧读取逻辑验证解密后的文件哈希。
5. 现有备份生命周期、恢复工具包、导入导出、保留清理及协议回归通过。类型、Lint 和架构检查报告真实结果。

## 实施与验证（2026-10-29）

- 修改 `backup`、`services` 的 Git adapter，以及 Desktop 原生回归脚本；生产代码与命令净增 136 行，测试净增 335 行。Host 的全局快速 JSON 禁用补丁已撤回；保留既有 stderr / FatalError 诊断。
- 原有 GitBackupService / profile 执行锁仍是唯一 owner；capture、staging、manifest 最后写入、checkpoint 和下一周期提交顺序沿用现有实现。没有协议、RPC 或持久化字段迁移。
- 修复前真实 Electron 的 201 MiB canonical 与 152 MiB seal 探针均触发原生 Zone OOM；修复后两个探针均正常退出。永久原生回归明确开启快速 JSON，201 MiB 启动自动备份、v2 解密哈希校验和重启不重复上传通过。
- `pnpm test:automatic-backup`：485 项服务 / 协议 / 生命周期测试和 35 项 UI 模型测试全部通过；`pnpm test:automatic-backup:native`：1 项真实 Electron 回归通过。涵盖旧版独立解密器、旧版封装读取、分块 Unicode / Base64 边界和离线导入导出。
- `pnpm typecheck`、`pnpm lint`、变更文件格式检查、`git diff --check` 通过；`pnpm architecture:check --changed` 基线 0、新增违规 0。
- 基线 freshness 命令执行失败，原因是远端 Git SSH 连接中断；未将其报告为通过。没有修改用户原 profile 或数据库；尚未生成安装包，原用户 Mac 仍需使用新构建验证。
