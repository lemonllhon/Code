import { redactFeedbackText } from "./feedbackPrivacy.js";
import { isSystemBrowserUrl } from "./platform.js";

export type FeedbackTicketType = "bug" | "usage" | "feature" | "performance";

export type FeedbackTicketStatus =
  | "已提交"
  | "信息不足"
  | "已采纳"
  | "答复关闭"
  | "已归档"
  | "已拒绝"
  | "开发中"
  | "已解决"
  | "已上线";

export type FeedbackAttachmentKind = "log" | "image" | "other";

/** 旧版桌面端只返回文件位置和大小，缺少统计时不能推断没有日志。 */
export interface FeedbackLogArchive {
  path: string;
  size: number;
  includedLogFiles?: number;
  truncatedLogFiles?: number;
}

export type FeedbackTicketModule =
  | "Plugin / MCP"
  | "Agent任务执行失败"
  | "模型配置 / API Key"
  | "模型调用报错"
  | "权限 / 配置保存"
  | "SSH连接失败"
  | "WSL连接失败"
  | "UI布局 / 交互"
  | "模型响应慢 / 额度"
  | "崩溃 / Internal Error"
  | "文档 / 使用咨询"
  | "其它";

export type FeedbackTicketFramework = "lcode-agent";

/**
 * UI 层 Select 不允许空字符串作为可选项 value（Radix 会抛错），
 * 这里给『未指定』提供一个 sentinel；提交工单前会被转换成 undefined。
 */
export const FEEDBACK_FRAMEWORK_NONE = "none" as const;
export type FeedbackTicketFrameworkSelectValue =
  | FeedbackTicketFramework
  | typeof FEEDBACK_FRAMEWORK_NONE;

export type FeedbackTicketSeverity = "P1-高" | "P2-中" | "P3-低";

export interface FeedbackReporter {
  user_id?: string;
  username?: string;
  display_name?: string;
}

export interface FeedbackDeviceInfo {
  appVersion?: string;
  buildCommitId?: string;
  buildTime?: string;
  electronVersion?: string;
  nodeVersion?: string;
  osType?: string;
  osPlatform?: string;
  osRelease?: string;
  osVersion?: string;
  osArch?: string;
  /** 提交反馈时的当前 Agent。单 LCode Agent 模式下固定为 LCode Agent。 */
  agentProvider?: string;
  /** 提交反馈时归一到反馈平台的框架标识，当前固定为 lcode-agent。 */
  agentFramework?: FeedbackTicketFramework;
  /** 提交反馈时当前模型配置里的原始选中值。 */
  agentModel?: string;
  /** 提交反馈时从模型列表匹配到的展示名；没有时回退到 agentModel。 */
  agentModelDisplay?: string;
  /** 提交反馈时当前模型列表的可选项数量。 */
  agentModelOptionCount?: number;
  /** 提交反馈时当前模型列表的展示名预览，用于排查配置上下文。 */
  agentModelOptionsPreview?: string[];
  hostname?: string;
  deviceMid?: string;
}

export interface CreateFeedbackTicketInput {
  title: string;
  description: string;
  type: FeedbackTicketType;
  severity?: FeedbackTicketSeverity;
  module?: FeedbackTicketModule;
  framework?: FeedbackTicketFramework;
  source?: string;
  reporter?: FeedbackReporter;
  device?: FeedbackDeviceInfo;
  /** 用户选填的联系方式（邮箱或其他社交账号），后端不强制要求。 */
  contact?: string;
  /** 当前界面语言，仅用于请求头透传，不写入后端工单正文。 */
  locale?: "zh-CN" | "en-US";
}

export interface FeedbackTicketLatestReply {
  message_id: string;
  author?: string | null;
  is_staff: boolean;
  body: string;
  created_at: string;
  updated_at?: string | null;
}

export type FeedbackTicketUnreadReason = "status" | "reply" | "updated";

export interface FeedbackUnreadSummary {
  unreadCount: number;
  unreadTicketIds: string[];
  latestTicketId?: string | null;
  latestUnreadReason?: FeedbackTicketUnreadReason | null;
}

export interface FeedbackTicketSummary {
  id: string;
  title: string;
  type: FeedbackTicketType;
  severity?: FeedbackTicketSeverity;
  module?: FeedbackTicketModule;
  status: FeedbackTicketStatus;
  assignee_id?: string | null;
  /** 当前处理人的展示名（由后端填充）；未指派为 null */
  assignee_display?: string | null;
  /** 后端返回的报告人展示名 */
  reporter_display?: string | null;
  /** 自上次查看以来是否有新动作 */
  unread?: boolean;
  /** 触发未读的原因（用于 UI 展示新回复或状态更新提示） */
  unread_reason?: FeedbackTicketUnreadReason | null;
  /** 关联 GitHub Issue 的公开评论总数 */
  comment_count?: number;
  /** 最新一条公开回复摘要（官方回复或社区评论） */
  latest_reply?: FeedbackTicketLatestReply | null;
  /** 最近一次用户动作时间 */
  last_user_activity_at?: string | null;
  /** 关联的外部公开跟踪链接（例如 lemon-casino/LemonCode GitHub Issue URL）。 */
  external_url?: string | null;
  created_at: string;
  updated_at: string;
}

export type FeedbackTicketEventType =
  | "created"
  | "status_changed"
  | "assignee_changed"
  | "staff_replied"
  | "user_replied";

export interface FeedbackTicketEvent {
  id: number;
  type: FeedbackTicketEventType;
  summary: string;
  actor_display_name?: string | null;
  payload?: Record<string, unknown> | null;
  created_at: string;
}

export interface FeedbackAttachment {
  id: number;
  kind: FeedbackAttachmentKind;
  filename: string;
  size: number;
  sha256?: string | null;
  redacted: boolean;
  content_type?: string | null;
  download_url?: string | null;
  preview_url?: string | null;
  created_at: string;
}

export interface FeedbackCommentAttachment {
  id: number;
  filename: string;
  size: number;
  content_type?: string | null;
  download_url?: string | null;
  preview_url?: string | null;
}

export interface FeedbackComment {
  id: number;
  /** 后端 message_id，用于补充消息创建后继续把附件绑定到该 message。 */
  message_id?: string;
  author_user_id?: string | null;
  author_display_name?: string | null;
  body: string;
  attachments?: FeedbackCommentAttachment[];
  is_staff: boolean;
  created_at: string;
}

export interface FeedbackTicketDetail extends FeedbackTicketSummary {
  description: string;
  framework?: FeedbackTicketFramework;
  reporter?: FeedbackReporter | null;
  device?: FeedbackDeviceInfo | null;
  attachments: FeedbackAttachment[];
  comments: FeedbackComment[];
  events: FeedbackTicketEvent[];
  lark_record_id?: string | null;
}

export interface FeedbackListQuery {
  mine?: boolean;
  status?: FeedbackTicketStatus;
  type?: FeedbackTicketType;
  offset?: number;
  limit?: number;
  /** 手动刷新列表时为 true，向网关同步未关闭工单的最新 GitHub Issue 状态。 */
  refreshStatuses?: boolean;
}

export interface FeedbackListResult {
  items: FeedbackTicketSummary[];
  total: number;
}

export const FEEDBACK_TICKET_MODULES: FeedbackTicketModule[] = [
  "Plugin / MCP",
  "Agent任务执行失败",
  "模型配置 / API Key",
  "模型调用报错",
  "权限 / 配置保存",
  "SSH连接失败",
  "WSL连接失败",
  "UI布局 / 交互",
  "模型响应慢 / 额度",
  "崩溃 / Internal Error",
  "文档 / 使用咨询",
  "其它",
];

export const FEEDBACK_TICKET_TYPES: { value: FeedbackTicketType; label: string }[] = [
  { value: "bug", label: "Bug 反馈" },
  { value: "usage", label: "使用问题" },
  { value: "feature", label: "功能建议" },
  { value: "performance", label: "性能问题" },
];

export const FEEDBACK_TICKET_SEVERITIES: FeedbackTicketSeverity[] = ["P1-高", "P2-中", "P3-低"];

export const DEFAULT_FEEDBACK_TICKET_FRAMEWORK: FeedbackTicketFramework = "lcode-agent";

export const FEEDBACK_TICKET_FRAMEWORK_OPTIONS: {
  value: FeedbackTicketFramework;
  label: string;
}[] = [{ value: "lcode-agent", label: "LCode Agent" }];

/** 含「未指定」的完整列表，供管理端等场景使用。 */
export const FEEDBACK_TICKET_FRAMEWORKS: {
  value: FeedbackTicketFrameworkSelectValue;
  label: string;
}[] = [{ value: FEEDBACK_FRAMEWORK_NONE, label: "未指定" }, ...FEEDBACK_TICKET_FRAMEWORK_OPTIONS];

export const LCODE_GITHUB_REPO_URL = "https://github.com/lemon-casino/LemonCode";
export const LCODE_GITHUB_ISSUES_URL = `${LCODE_GITHUB_REPO_URL}/issues`;
const MAX_GITHUB_NEW_ISSUE_URL_LENGTH = 6000;

function redactPublicIssueText(raw: string): string {
  return redactFeedbackText(raw)
    .replace(/\b(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/g, "[REDACTED]")
    .replace(/\b(glpat-[A-Za-z0-9_-]{20,})\b/g, "[REDACTED]")
    .replace(/\b(sk-[A-Za-z0-9_-]{16,})\b/g, "[REDACTED]")
    .replace(/\b(AKIA[0-9A-Z]{16})\b/g, "[REDACTED]");
}

export function resolveFeedbackTicketExternalUrl(ticket: {
  id: string;
  external_url?: string | null;
}): string {
  const explicit = ticket.external_url?.trim();
  if (explicit && isSystemBrowserUrl(explicit)) {
    return explicit;
  }
  const issueMatch = /^(?:#|GH-)?(\d{1,10})$/iu.exec(ticket.id.trim());
  if (issueMatch) {
    return `${LCODE_GITHUB_ISSUES_URL}/${issueMatch[1]}`;
  }
  return LCODE_GITHUB_ISSUES_URL;
}

export function buildLCodeGitHubNewIssueUrl(params: {
  title?: string;
  description?: string;
  type?: FeedbackTicketType;
  module?: FeedbackTicketModule;
  severity?: FeedbackTicketSeverity;
  modelDisplay?: string;
  appVersion?: string;
  osPlatform?: string;
  osArch?: string;
}): string {
  const rawDescription = params.description?.trim() ?? "";
  const rawTitle = params.title?.trim() ?? "";
  if (!rawDescription && !rawTitle) {
    return `${LCODE_GITHUB_ISSUES_URL}/new`;
  }

  const redactedDesc = redactPublicIssueText(rawDescription);
  const firstLine =
    redactedDesc
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const prefix =
    params.type === "feature"
      ? "[Feature]"
      : params.type === "performance"
        ? "[Performance]"
        : params.type === "usage"
          ? "[Usage]"
          : "[Bug]";
  const cleanTitleBase = redactPublicIssueText(rawTitle || firstLine).slice(0, 80) || "Feedback";
  const finalTitle = cleanTitleBase.startsWith("[")
    ? cleanTitleBase
    : `${prefix} ${cleanTitleBase}`;

  const suggestion = params.type === "feature";
  const envLines = [
    params.appVersion ? `- LCode Version: \`${redactFeedbackText(params.appVersion)}\`` : null,
    params.osPlatform || params.osArch
      ? `- Platform: \`${[params.osPlatform, params.osArch].filter(Boolean).join("-")}\``
      : null,
    !suggestion && params.module ? `- Module: ${params.module}` : null,
    !suggestion && params.severity ? `- Severity: ${params.severity}` : null,
    !suggestion && params.modelDisplay
      ? `- Model: \`${redactFeedbackText(params.modelDisplay)}\``
      : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  const buildUrlWithDesc = (descSlice: string): string => {
    const body = [
      suggestion ? "### 优化建议" : "### 问题描述",
      "",
      descSlice || cleanTitleBase,
      ...(envLines ? ["", "### 运行环境", "", envLines] : []),
    ].join("\n");
    const url = new URL(`${LCODE_GITHUB_ISSUES_URL}/new`);
    url.searchParams.set("title", finalTitle);
    url.searchParams.set("body", body);
    return url.toString();
  };

  let candidateDesc = redactedDesc.slice(0, 2400);
  let builtUrl = buildUrlWithDesc(candidateDesc);
  while (builtUrl.length > MAX_GITHUB_NEW_ISSUE_URL_LENGTH && candidateDesc.length > 200) {
    candidateDesc = `${candidateDesc.slice(0, Math.floor(candidateDesc.length * 0.75))}…`;
    builtUrl = buildUrlWithDesc(candidateDesc);
  }
  return builtUrl;
}
