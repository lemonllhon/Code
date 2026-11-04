# Google / Copilot 稳定身份迁移

承接 2026-11-04 B07。Google userinfo 的 subject 和 GitHub `/user` 数字 ID 由原 native driver 的已授权请求证明；email/login 只作显示与历史别名。现有 ProviderAccountStorage/admission 是唯一身份与凭据 owner，不新增数据库或 Renderer 身份缓存。

新 native grant 保存 `nativeSubjectId`，identityKey 编码 `[channel, "subject", subject, realm]`，opaque subject 保留大小写。Google 按 gemini/antigravity 渠道隔离；Copilot realm 为规范 GitHub host（空值为 github.com），数字 ID 不跨企业合并。本地客户端只提供 email/login 时继续旧身份，不伪造 subject。可移植备份保留已证明 subject。

admission 对新旧 grant 用同一个公共 helper 推导：新明确 subject 优先；旧 `accountId` 为纯数字时允许迁移。已证明相同 subject 可承接原连接、用户别名、启停、模型覆盖及历史用量归属，不因 email/login 改名创建第二账号。不同 subject/realm 即使 email/login 或 token 相同也不合并。仅一方有 subject 的旧记录只在同渠道、同 realm、同一私有凭据且唯一匹配时升级；不凭 alias 相等合并，防止旧邮箱/登录名被重新分配。缺失 subject 的重新授权不能擦除已确认 subject。

本地来源的 email/login key 与 Host 的 subject key 分别保存：`localSource` 记录只读客户端身份和凭据摘要，不作为第二账号 owner。未变化的来源保留 Host 已续期令牌；已证明 subject 的来源改名或令牌变化时，由原 driver 的网络适配器重新读取 Google userinfo / GitHub user，只有相同 subject 和 realm 才能继续。不同 realm 在发请求前拒绝，不向另一企业转发凭据；验证失败或取消不写入。提交仍经过原 Context/CAS，不新增后台探测或重试。本地跟随不能把稳定 key 覆盖成邮箱 key。

```mermaid
sequenceDiagram
  participant D as native driver
  participant S as 原 ProviderAccountStorage
  participant C as 原账号 Context/CAS
  D->>D: 经原网络请求证明 user ID / realm
  D->>S: 原授权 attempt 提交 grant
  S->>S: 锁内归一新旧身份，唯一匹配并递增 generation/epoch
  S-->>C: 原 connectionId 与新代次
  C->>S: 旧刷新迟到提交
  S-->>C: stale 拒绝；删除/重登不复活旧凭据
```

验收覆盖改名、legacy key、跨 host/subject、未知旧身份的同凭据唯一迁移、歧义不合并、缺字段重登、本地来源迁移后跟随/同 subject 轮换/被回收 alias 拒绝/跨企业零请求、备份/冷恢复和既有删除/迟到刷新矩阵。隐私与记忆继续运行原 synthetic corpus、provenance/hash/parent 边界用例，不接入外部 PII 模型或记忆库。
