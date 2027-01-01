# 反馈提交网关、默认诊断日志与我的反馈管理

## 产品规则

### 从群聊反馈问题

- 侧栏的项目群和自由群共用群聊行。基础反馈服务可用时，在右键菜单底部用分隔线隔开「反馈问题」与删除操作。运行、等待审批和恢复中都能反馈。选择后仅打开现有反馈中心的新建表单，不切换群、不唤醒成员、不改变群或任务状态。
- 以被右键选中的 `TeamRoomSummary` 生成可编辑的群聊问题模板，包含群 ID、分段、消息序号、项目绑定方式、成员数、待审批和限流数，以及问题和期望结果填写区。公开描述只使用这些必要字段并经反馈脱敏，不写入群名、项目名或路径、消息、群目标、成员姓名、原始错误或成员会话标识。
- 复用任务反馈的缺陷类型、Agent 任务模块、中等优先级、截图及可关闭的默认诊断日志。群聊可能有多个模型，两条提交渠道均不关联其他活动会话的模型。反馈中心独占草稿和提交流程，只有用户主动提交才创建工单或上传附件。

```mermaid
sequenceDiagram
  participant U as 用户
  participant R as 侧栏群聊行
  participant F as 反馈中心
  participant S as 反馈服务
  U->>R: 选择反馈问题
  R->>F: 菜单关闭后打开该群的脱敏草稿
  F-->>U: 编辑问题与选择附件
  opt 用户确认提交
    F->>S: 复用现有工单与附件流程
  end
```

### 通用反馈流程

1. **反馈服务目标与 GitHub 仓库绑定**：
   - 应用内反馈服务（`createFeedbackService`）默认请求官网边缘网关 `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1`（`https://code.lemon.vin/api/v1`），允许显式 `apiBaseUrl` 或环境变量 `LCODE_FEEDBACK_API_BASE` 覆盖；不再默认请求历史域名 `zcode.z.ai`。
   - 内置 `config/default.json` 的 `feedback_url` 统一指向 `https://github.com/lemon-casino/LemonCode/issues`，消除历史外部表单残留。
2. **默认开启上传脱敏诊断日志**：
   - 所有打开反馈提交表单的入口（通用问题上报、会话错误横幅、订阅异常面板、SSH/WSL/Docker 连接失败页、任务列表与分组右键菜单、工作区页眉）均默认勾选「上传诊断日志」（`includeLogs: true`），用户可按需手动关闭；界面提示文案与默认开启行为严格一致。
   - 诊断日志继续复用唯一归档入口 `createFeedbackDiagnosticArchive`（仅打包当日白名单脱敏日志，不含数据库、配置文件或对话轨迹）。
3. **双通道提交（官网免登录代提 Issue + 浏览器直跳 GitHub Issues）**：
   - **应用内一键提交（默认主按钮）**：向官网 Worker `POST /api/v1/feedback/ticket` 提交工单；Worker 使用服务端加密 Secret `GITHUB_FEEDBACK_TOKEN` 在 `lemon-casino/LemonCode` 自动创建公开 GitHub Issue，并返回 `{ ticket_id, issue_number, external_url, upload_token, attachments_enabled }`。随后客户端按 `POST /api/v1/feedback/attachment/upload-credential` 与 `PUT` 流式直传截图和诊断日志 `.zip` 至私有 Cloudflare R2 存储桶（`FEEDBACK_BUCKET`）。
   - **直跳 GitHub 提交（次级按钮）**：提交表单底部提供「去 GitHub Issues」按钮，点击后调用 `IPlatformService.openExternal` 打开 `https://github.com/lemon-casino/LemonCode/issues/new`（已输入内容时自动预填脱敏标题、描述及版本/系统/模型环境并限制 URL 长度 `<= 6000` 字符；空白时打开仓库 Issues 列表），供用户使用自己的 GitHub 账号直接提交。
4. **GitHub Token 与公开仓库隐私零泄露边界**：
   - `GITHUB_FEEDBACK_TOKEN` 仅存于 Cloudflare Workers 云端加密 Secret（推荐使用仅授权 `lemon-casino/LemonCode` 单公开仓、`Issues: Read and write` 单一权限的 Fine-grained PAT），绝不进入客户端安装包、源码、响应体或错误回显。
   - `lemon-casino/LemonCode` 为公开仓库：公开 Issue 正文仅包含脱敏后的问题描述、分类标签与非敏感系统/版本/模型表；**用户选填的 `contact`（邮箱/微信号）、原始 `X-Device-Mid` 以及诊断日志 `.zip` / 截图原文件绝不公开暴露在 Issue 正文中**，仅写入私有 R2 存储桶（管理员凭常量时间校验的 `FEEDBACK_ADMIN_KEY` 或 Cloudflare R2 控制台读取）。
   - 附件上传凭据由 Worker 基于 `GITHUB_FEEDBACK_TOKEN` 进行带域隔离前缀的 HMAC-SHA256 签名（30 分钟有效，绑定 `ticket_id`、`device_mid` 与单附件大小/类型），防止未授权写入他人反馈目录；若 Worker 尚未绑定 `FEEDBACK_BUCKET`，上传凭证返回 `mode: "noop"`，确保 Issue 创建与提交主流程不失败。
5. **「我的反馈」支持一键跳转、状态与官方回复同步、未读通知及仅本地删除**：
   - `FeedbackTicketSummary` 包含可选 `external_url?: string | null`、`comment_count?: number`、`latest_reply?: FeedbackTicketLatestReply | null`、`unread?: boolean` 与 `unread_reason?: "status" | "reply" | "updated" | null`；每次在当前设备成功创建的反馈均持久化至本机 `FeedbackLocalTicketStore`（`tickets.json`，按宿主 `deviceMid` 隔离，并持久化已读水位 `seen_status` / `seen_updated_at` / `seen_comment_count` / `seen_latest_reply_id`）。
   - **经 `cfworker-remote` 同步状态与回复（国内用户全链路可达）**：
     - `cfworker-remote` 升级 `GET /api/v1/feedback/ticket/:id` 并新增批量端点 `POST /api/v1/feedback/tickets/sync`（单批最多 20 个合法 Issue 编号，利用 Cloudflare 边缘缓存对单条公开 Issue 摘要短缓存 30 秒以保护 GitHub API 配额）。
     - 网关将 GitHub Issue 的 `state`、`state_reason` 与原生 `status`（`Backlog`/`Todo`/`In progress`/`In review`/`Done`/`Not planned`/`Duplicate` 等）精细映射为既有 `FeedbackTicketStatus`（`已提交`/`已采纳`/`开发中`/`信息不足`/`已解决`/`已拒绝`/`已归档`），并在 `issue.comments > 0` 时拉取最新评论返回脱敏后的 `comment_count`、`latest_reply` 与 `messages`（`OWNER`/`MEMBER`/`COLLABORATOR` 标记为 `is_staff: true`）。
     - 若线上网关尚未部署批量同步端点（返回 404/405），客户端 `FeedbackHttpClient` 自动优雅降级为既有 `GET /api/v1/feedback/ticket/:id`，仍可依据 `status` 与 `updated_at` 检测更新并点亮未读提示。
     - 宿主 `createFeedbackService` 统一拥有轮询冷却、并发去重、所有 GitHub 编号工单（不仅限「已提交」）的远端同步、已读水位落盘（`markRead`）以及 `onDidChangeUnread` 广播；本机无反馈记录时零网络请求。
   - **跳转功能**：每条反馈记录提供「在 GitHub 打开」跳转按钮，经 `IPlatformService.openExternal` 打开该条反馈关联的 `external_url`（历史无 `external_url` 记录若 ID 为 `#<数字>` 则推导至 `https://github.com/lemon-casino/LemonCode/issues/<数字>`，否则回退仓库 Issues 首页）。
   - **本地删除功能**：`IFeedbackService` 新增 `deleteLocal(id: string): Promise<void>`，仅从本机 `FeedbackLocalTicketStore` 移除该记录，不调用远端删除、不影响 GitHub 上已创建的 Issue；删除未读记录时同步更新未读计数，删除失败时保留原列表行并展示错误提示。

## 状态所有者与时序

| 状态 / 职责                               | 唯一所有者                                                               | 接口 / 存储落点                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 提交表单草稿与默认 `includeLogs: true`    | `packages/ui` `useFeedbackStore` / `FeedbackSubmitForm`                  | `openSubmit` / `startSimplifiedFeedbackSubmission`                 |
| 本机脱敏日志归档与反馈历史持久化          | `packages/services` `createFeedbackService` + `FeedbackLocalTicketStore` | `IFeedbackService.create / list / deleteLocal` (`tickets.json`)    |
| 外部链接安全打开（桌面 & 手机 Web）       | `IPlatformService`                                                       | `platform.openExternal(url)`                                       |
| GitHub Issue 代提、双层限流与 R2 私有附件 | `cfworker-remote` `src/feedback/feedback-gateway.ts`                     | `/api/v1/feedback/*` + `GITHUB_FEEDBACK_TOKEN` + `FEEDBACK_BUCKET` |

```mermaid
sequenceDiagram
  participant UI as LCode Desktop / Web UI
  participant Host as Host IFeedbackService
  participant Local as FeedbackLocalTicketStore
  participant Worker as cfworker-remote (code.lemon.vin)
  participant GH as GitHub Issues (lemon-casino/LemonCode)
  participant R2 as Cloudflare R2 (私有桶)

  alt 用户点击「去 GitHub Issues」
    UI->>UI: 生成脱敏预填 URL (<=6000 字符)
    UI->>GH: platform.openExternal (用户自有 GitHub 账号提交)
  else 用户点击「提交反馈」(默认开启上传诊断日志)
    UI->>Host: create(ticketInput)
    Host->>Worker: POST /api/v1/feedback/ticket (X-Device-Mid)
    Worker->>Worker: 客户端+IP 双层限流 & 脱敏清洗 (剥离 contact/deviceMid)
    Worker->>GH: POST /repos/lemon-casino/LemonCode/issues (服务端 Secret Token)
    GH-->>Worker: { number, html_url }
    opt R2 已绑定 FEEDBACK_BUCKET
      Worker->>R2: 私有保存 tickets/<id>/meta.json (含联系方式与环境快照)
    end
    Worker-->>Host: { ticket_id: "#123", external_url, upload_token }
    Host->>Local: upsert(deviceMid, ticketSummary 含 external_url)
    par 上传截图与当日脱敏诊断日志 ZIP
      Host->>Worker: POST /api/v1/feedback/attachment/upload-credential (upload_token)
      Worker-->>Host: { mode: "direct-put", upload_url, headers }
      Host->>Worker: 流式 PUT 附件字节 (支持进度与取消)
      Worker->>R2: 私有写入 tickets/<id>/attachments/<attId>-<name>
    end
    UI->>Host: list() / deleteLocal(id)
    UI->>GH: 点击「跳转」-> platform.openExternal(external_url)
    Host->>Local: 点击「删除」-> 仅移除本机 tickets.json 对应条目
  end
```

## 验收场景

- **群聊反馈**：右键选择未打开的项目群或自由群，问题与期望结果排在诊断摘要前。切换群后草稿不串用，取消不提交。存在其他活动模型时，两条提交渠道均不携带该模型；开关日志只影响本次附件流程。

1. **默认勾选诊断日志**：从任意入口打开提交反馈弹窗，日志开关默认处于开启状态；用户可手动关闭；中英文说明文案与默认开启一致。
2. **Token 零泄露与隐私隔离**：Worker 未配置 `GITHUB_FEEDBACK_TOKEN` 时返回安全业务提示且不暴露任何内部配置；配置后创建公开 GitHub Issue 时，Issue 正文绝不包含用户 `contact`、完整 `device_mid` 或可匿名下载日志的公开链接，且任何上游报错均不回显请求头或 Token。
3. **R2 流式附件上传与无 R2 优雅兼容**：绑定 `FEEDBACK_BUCKET` 时截图与 `.zip` 诊断包流式写入私有 R2，伪造或过期 `upload_token` 返回 `401` 拒绝写入，管理员凭 `FEEDBACK_ADMIN_KEY` 可安全下载；未绑定 `FEEDBACK_BUCKET` 时上传凭证返回 `noop`，工单创建与本地记录依然成功。
4. **直跳 GitHub 与「我的反馈」管理**：表单点击「去 GitHub Issues」在浏览器打开预填的 `lemon-casino/LemonCode/issues/new`；在「我的反馈」中点击「跳转」打开对应 Issue 链接，点击「删除」仅从本机 `tickets.json` 删除该条记录且刷新后不再出现。

## 2026-12-21 工单路径脱敏与大日志

反馈正文及私有诊断文本继续使用 shared 的同一个脱敏入口。工作区字段、非用户目录的本地绝对路径、远程工作区标识及用户目录路径均须脱敏，保留普通相对文件名、错误类别和追踪编号。此规则不改变模型载荷或用户手动导出的日志。已发布内容和既有对象不自动改写。

归档服务仅收当天的白名单普通文件。在单文件或剩余总预算不够时，从已验证文件句柄读有限尾段，只保留完整可辨认的日志记录，不能把截断的多行密钥、正文、乱码或二进制片段当安全文本。保留硬链接、链接、打开后身份、短读和严格解码检查。按实际读取与脱敏后大小较大者扣减预算。about.txt 区分收集、截尾、跳过及原因。无可用日志不上传空 ZIP，已创建工单仍成功，用户可见未附日志提示。

```mermaid
sequenceDiagram
  participant UI as 反馈提交任务
  participant Host as 反馈服务
  participant Main as 归档入口
  UI->>Host: 工单创建后按用户选择请求诊断包
  Host->>Main: 关联 requestId，收集最小诊断文本
  Main-->>Host: 文件、大小与可选的收集和截尾数量
  Host-->>UI: 同一次归档的统计
  opt 有日志或旧版未提供数量
    UI->>Host: 上传该工单附件，失败沿用原有处理
  end
  UI->>Host: 清理本次临时文件
  UI->>UI: 展示实际收集情况
```

脱敏占位符比原值长而导致超限时，也要在预算内保留最后的完整记录。验收覆盖普通与超限文件、脱敏后膨胀、UTF-8 跨字符边界、截断敏感内容、硬链接、当日范围、空归档和旧版无统计回包。统计仅为原回包的可选字段，不新增持久化状态。

超限尾段按完整记录分批脱敏，批间让出主进程事件循环。含有跨行密钥起始标志时仍整段处理。单条记录超过常规批次时也不得截断字段。长字符串的字段匹配只从键的开头开始；验收检查跨批次的长输入与私钥不进入压缩包，前后事件仍可用。

后台卡片即使已收起，用户暂停日志上传后也必须能直接看到并使用“继续上传”。继续时复用同一工单及归档，仍展示本次收集情况，最终清理临时文件。
