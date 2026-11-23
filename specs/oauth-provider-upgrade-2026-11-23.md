# OAuth 增量吸收：2026-11-23

## 产品规则与所有权

本轮按逐包固定 pin 吸收可证明的协议修复。Host 的 ProviderAccounts、Quotas、Runner 和 requestSessionKey 仍为唯一账号、额度、派发及会话所有者；Worker 仅转换一次请求。无新增后台更新任务、业务状态副本或存储迁移。

1. Antigravity CLI 固定到 0.1.95，识别 CLI 新的纯文字账号停用提示为 403 permission_error，容量繁忙提示为 503 overloaded_error。保留原始拒绝原因，不清空凭据、不变成缺 CLI，不作为成功正文。一次 admission 最多一次 ACP prompt；后台更新、空回答重问、提示词身份改写和系列型号替代仍禁用。后续 0.1.96–113 的账号缓存和近似历史复用涉及复制凭据与跨请求会话匹配，需独立证明原 Host 身份和历史投影兼容，未作为本轮升级一并启用。
2. Factory 固定到 0.1.49，仅吸收 0.1.48–49 的 conversation session 和 Gemini model-first 序列化。会话关联由 Host 的 requestSessionKey 提供；输入伪造的私有会话 header 清除，128 字符截断前必须先哈希 Host key，防止相同长 workspace 前缀串会话。同会话稳定、不同 workspace/remote/session 隔离；Host key 缺失时每次生成独立值，不能从调用者 x-lcode-session-id 恢复或共享会话。0.1.50–56 的内容改写和重命名后再发不采用。
3. WorkBuddy 固定到 0.2.37：仅 kimi-k3.1-pro 及其后缀型号的 call-only assistant 正文转为空格；普通模型、非空文字、媒体、工具参数/配对与原历史保持原样；不生成第二次请求。
4. Trae 固定到 0.2.48：使用目录声明的输出上限，显式较小限制优先；企业请求同时带 enterprise_custom_hyper_params 的限制，保留企业 metadata，拒绝后不能改个人计费。达到实际限制或企业已知 2000-token 截断时报告 length；只丢弃明确截断且 JSON 不完整的工具调用，完整调用和前文保留。CLI/runtime 按原 length 续写策略决定下一次 admission。新增企业授权入口须保持个人方法 0、企业方法 1；中英文界面必须可区分，中文由原 UI 文案投影负责翻译，不能修改提交的 methodId；原 debug 环境入口不在 LCode 开启。
5. ZCode 固定到 0.1.69：原 checkin owner 依据 until 继续半小时重读。相同账号/北京时间日/plan 的 claimed、done、captcha 不重复 POST，新 plan 可领取；账号隔离、跨天重置、领取后目录和额度失效 effects 保持。重启后的服务器幂等结果是事实，不伪造持久领取记录。
6. Kiro 固定到 0.1.41：奖励 EXHAUSTED 仍展示，但不能算可花费；只有厂商 ACTIVE 且未过期且剩余大于零的奖励可使已满月额度旁置。规范化必须在原 Quotas 投影中保留可用奖励的实际限制，不把所有 aside 泛化成无限可用，也不自动开启收费 overage。不同区域的展示行不能盖过原选定区域/总量约束。奖励后置排序需原 Scheduler 显式契约，本轮不引入第二条排序策略。

```mermaid
sequenceDiagram
  participant R as 原 Runtime / Host
  participant A as 原 Admission / Quotas
  participant W as account Worker / 固定插件
  participant V as 厂商或 agy ACP
  R->>A: 原身份、workspaceIdentity、会话与模型
  A-->>R: 一次物理 attempt 许可
  R->>W: grant generation / signal / Host requestSessionKey
  W->>W: 按固定协议转换发送副本
  W->>V: 一次请求或一次 ACP prompt
  V-->>W: 正文、工具、usage、结束或拒绝
  W-->>R: 原始证据 + 正确 finish/error
  R->>A: 原 finish / 冷却 / 单独后续准入
  Note over R,W: 取消/替换后迟到结果按原代次丢弃；桌面 continuous 和手机 replayable 仍共用原 owner
```

## 先行回归与交付

- 新旧 agy 停用文字与 busy（分片/非流式）在真实 Worker/假 ACP 中分类正确；prompt 次数保持 1，CLI 依赖诊断不受影响。
- Factory 实际发送 header：同会话稳定；长公共前缀不同会话分离；伪造私有 header 不生效；Gemini 大正文首字段是 model，其他内容不丢。
- WorkBuddy 仅目标模型空正文补位，工具 id/name/arguments 不变。
- Trae body 显式/默认限制、JSON 与 SSE 截断、完整与不完整工具参数、企业拒绝零个人重发；必要 UI/方法契约回归。
- ZCode 晚到第二个 plan、同 plan 不重领、账号与跨天隔离；成功后原 quota/catalog effects 和 until 均保留。
- Kiro ACTIVE/EXHAUSTED/过期奖励、真实耗尽、区域总量和 Host normalizer/routing 回归。
- 固定 source 原字节/hash/许可、Worker、Agent、notice/inventory 与 index/HEAD 对应；根类型/lint/架构、本轮文件格式和受影响供应商矩阵通过后自动 commit，不推送、不发布；并行任务造成的无关全仓格式失败独立报告。

真实账号操作与厂商推理未作为本轮自动验收；夹具验证与真实厂商调用分开报告。

## Windows 桥接清理

本轮完整回归确认：Worker 已等原子进程 close，但刚由系统编译器生成的 nc.exe 偶发仍被 Windows 短暂占用，rm 报 EPERM，使双会话用例在清理阶段 exit 1。桥接目录仍归原 agy adapter，只有该目录删除使用 Node fs.rm 的有界重试（最多额外重试 3 次、25ms 递增间隔）；不放宽父 transport 关闭预算，不增加 ACP prompt，不吞掉最终失败。Linux/macOS 保持一次删除。实际 Worker 连续准备 / 双会话 / 销毁必须仍在原时限内释放目录与子树。
