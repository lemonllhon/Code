import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildLCodeGitHubNewIssueUrl,
  LCODE_GITHUB_ISSUES_URL,
  LCODE_UPDATE_SERVICE_ORIGIN,
  resolveFeedbackTicketExternalUrl,
  type ApiClient,
  type ApiRequestInit,
} from "@lcode/shared";
import type { ICredentialService } from "#src/domains/providers/credential/credential.js";
import type { IOAuthService } from "#src/domains/providers/oauth/oauth.js";
import type { FeedbackUploadProgress } from "./feedback.js";
import { createFeedbackService } from "./feedbackService.js";

function createStubCredentialService(initialJwt: string | null = null): ICredentialService {
  const store = new Map<string, string>();
  if (initialJwt) {
    store.set("lcodejwttoken", initialJwt);
  }
  return {
    load: async (key) => store.get(key) ?? null,
    save: async (key, value) => {
      store.set(key, value);
    },
    delete: async (key) => {
      store.delete(key);
    },
  };
}

const stubOAuthService: IOAuthService = {
  getProviders: async () => [],
  getActiveProvider: async () => null,
  restoreCachedSession: async () => null,
  restoreCachedSessionState: async () => ({ status: "signed-out", user: null }),
  restoreSession: async () => null,
  startOAuthWithPolling: async () => {
    throw new Error("not implemented");
  },
  pollPendingOAuth: async () => null,
  handleCallback: async () => null,
  refreshToken: async () => {},
  logout: async () => {},
  logoutAll: async () => {},
  cancelPending: async () => {},
};

async function readBodyBytes(body: ApiRequestInit["body"]): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) {
    const reader = body.getReader();
    const chunks: Buffer[] = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(Buffer.from(next.value));
    }
    return Buffer.concat(chunks);
  }
  return Buffer.alloc(0);
}

test("GitHub suggestion drafts use the feature category without a bug template or diagnostics", () => {
  const url = new URL(
    buildLCodeGitHubNewIssueUrl({
      description: "Group my workflows\nBy active project",
      type: "feature",
      severity: "P2-中",
      modelDisplay: "session-only",
      appVersion: "6.9.4",
    }),
  );
  assert.equal(url.searchParams.get("title"), "[Feature] Group my workflows");
  const body = url.searchParams.get("body") ?? "";
  assert.match(body, /Group my workflows\nBy active project/);
  assert.match(body, /6\.9\.4/);
  assert.doesNotMatch(body, /问题描述|Severity|session-only/);
});

test("GitHub Issues URL helpers redact sensitive tokens, cap URL length, and resolve external links", () => {
  const fakePat = ["ghp", "1234567890abcdefghijklmnopqrstuvwx"].join("_");
  const fakeOpenAi = ["sk", "proj", "1234567890abcdefghijklmnopqrstuvwx"].join("-");
  const longText = `问题复现 Token=${fakePat} Key=${fakeOpenAi}\n${"堆栈日志行 ".repeat(900)}`;

  const newIssueUrl = buildLCodeGitHubNewIssueUrl({
    description: longText,
    type: "bug",
    module: "SSH连接失败",
    severity: "P1-高",
    modelDisplay: "GLM-5.1",
    appVersion: "6.6.32",
    osPlatform: "win32",
    osArch: "x64",
  });

  assert.equal(newIssueUrl.startsWith(`${LCODE_GITHUB_ISSUES_URL}/new?`), true);
  assert.equal(newIssueUrl.length <= 6000, true);
  assert.equal(newIssueUrl.includes(fakePat), false);
  assert.equal(newIssueUrl.includes(fakeOpenAi), false);

  const parsed = new URL(newIssueUrl);
  assert.match(parsed.searchParams.get("title") ?? "", /^\[Bug\]/u);
  assert.match(parsed.searchParams.get("body") ?? "", /SSH连接失败/u);

  assert.equal(
    resolveFeedbackTicketExternalUrl({
      id: "#128",
      external_url: "https://github.com/lemon-casino/LemonCode/issues/128",
    }),
    "https://github.com/lemon-casino/LemonCode/issues/128",
  );
  assert.equal(
    resolveFeedbackTicketExternalUrl({ id: "#256", external_url: null }),
    "https://github.com/lemon-casino/LemonCode/issues/256",
  );
  assert.equal(
    resolveFeedbackTicketExternalUrl({ id: "GH-42", external_url: "javascript:alert(1)" }),
    "https://github.com/lemon-casino/LemonCode/issues/42",
  );
  assert.equal(
    resolveFeedbackTicketExternalUrl({ id: "legacy-uuid-ticket" }),
    LCODE_GITHUB_ISSUES_URL,
  );
});

test("FeedbackService defaults to official service origin, streams direct-put attachments, refreshes status, and deletes local-only", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "lcode-feedback-service-test-"));
  t.after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  const localStoreDir = join(tempDir, "store");
  const archiveFile = join(tempDir, "diagnostic-logs.zip");
  const archivePayload = Buffer.from("PK\u0003\u0004mock-diagnostic-log-archive-bytes", "utf8");
  await writeFile(archiveFile, archivePayload);

  const recordedRequests: Array<{
    url: string;
    method: string;
    headers: Headers;
    bodyBytes: Buffer;
  }> = [];
  let remoteIssueStatus = "submitted";

  const apiClient: ApiClient = {
    request: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const bodyBytes = await readBodyBytes(init?.body);
      recordedRequests.push({ url, method, headers, bodyBytes });

      if (method === "POST" && url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/ticket`) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              ticket_id: "#128",
              title: "[Bug] 扫码连接诊断",
              status: "submitted",
              external_url: "https://github.com/lemon-casino/LemonCode/issues/128",
              upload_token: "utok_128_sig",
              attachments_enabled: true,
              created_at: 1_765_000_000_000,
              updated_at: 1_765_000_000_000,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (
        method === "POST" &&
        url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/attachment/upload-credential`
      ) {
        assert.equal(headers.get("x-feedback-upload-token"), "utok_128_sig");
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              attachment_id: "att_diag_1",
              max_size: 100 * 1024 * 1024,
              mode: "direct-put",
              upload_url: `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/attachment/upload/128/att_diag_1`,
              headers: {
                "x-feedback-put-token": "ptok_128_att_diag_1",
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (
        method === "PUT" &&
        url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/attachment/upload/128/att_diag_1`
      ) {
        assert.equal(headers.get("x-feedback-put-token"), "ptok_128_att_diag_1");
        return new Response(JSON.stringify({ code: 0, data: { attachment_id: "att_diag_1" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (
        method === "GET" &&
        url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/ticket/%23128`
      ) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              ticket_id: "#128",
              title: "[Bug] 扫码连接诊断",
              status: remoteIssueStatus,
              external_url: "https://github.com/lemon-casino/LemonCode/issues/128",
              created_at: 1_765_000_000_000,
              updated_at: 1_765_000_060_000,
              content: {
                description: "测试正文",
                category: "Bug反馈",
                function: "SSH连接失败",
                severity: "P2-中",
              },
              attachments: [],
              messages: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ code: 404, msg: `Unexpected ${method} ${url}` }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    },
  };

  let currentDeviceMid = "device-alpha";
  const previousEnvBase = process.env.LCODE_FEEDBACK_API_BASE;
  delete process.env.LCODE_FEEDBACK_API_BASE;
  t.after(() => {
    if (previousEnvBase !== undefined) {
      process.env.LCODE_FEEDBACK_API_BASE = previousEnvBase;
    }
  });

  // 即使存在历史 lcodejwttoken，也必须持久化到本地 tickets.json 并走本地删除语义。
  const service = createFeedbackService({
    credentialService: createStubCredentialService("legacy-jwt-token"),
    oauthService: stubOAuthService,
    apiClient,
    getDeviceMid: () => currentDeviceMid,
    localStoreDir,
  });

  const created = await service.create({
    title: "扫码连接诊断",
    description: "扫码后等待连接",
    type: "bug",
    module: "SSH连接失败",
    severity: "P2-中",
  });

  assert.equal(created.id, "#128");
  assert.equal(created.external_url, "https://github.com/lemon-casino/LemonCode/issues/128");
  assert.equal(recordedRequests[0]?.url, `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/ticket`);

  const progressEvents: FeedbackUploadProgress[] = [];
  const sub = service.onDynamicUploadProgress("prog-1")((evt) => {
    progressEvents.push(evt);
  });
  const uploaded = await service.uploadAttachmentWithProgress(
    "#128",
    "log",
    {
      path: archiveFile,
      filename: "diagnostic-logs.zip",
      contentType: "application/zip",
    },
    "prog-1",
  );
  sub.dispose();

  assert.equal(uploaded.size, archivePayload.byteLength);
  const putReq = recordedRequests.find((item) => item.method === "PUT");
  assert.ok(putReq);
  assert.deepEqual(putReq.bodyBytes, archivePayload);
  assert.equal(progressEvents[0]?.phase, "preparing");
  assert.equal(progressEvents.at(-1)?.phase, "complete");

  // 另一台设备提交的本地记录不应被当前设备的 deleteLocal 误删。
  currentDeviceMid = "device-beta";
  await service.create({
    title: "另一台设备的反馈",
    description: "保持隔离",
    type: "feature",
  });

  currentDeviceMid = "device-alpha";
  const beforeRefresh = await service.list({ mine: true });
  assert.equal(beforeRefresh.items.length, 1);
  assert.equal(beforeRefresh.items[0]?.status, "已提交");

  remoteIssueStatus = "resolved";
  const afterRefresh = await service.list({ mine: true, refreshStatuses: true });
  assert.equal(afterRefresh.items[0]?.status, "已解决");

  const requestCountBeforeDelete = recordedRequests.length;
  await service.deleteLocal("#128");
  assert.equal(
    recordedRequests.length,
    requestCountBeforeDelete,
    "deleteLocal must not send remote HTTP requests",
  );

  const afterDelete = await service.list({ mine: true });
  assert.equal(afterDelete.items.length, 0);

  currentDeviceMid = "device-beta";
  const otherDeviceList = await service.list({ mine: true });
  assert.equal(otherDeviceList.items.length, 1);
});

test("FeedbackService syncs replies and status changes via batch endpoint, persists read watermarks, and falls back to legacy GET when /tickets/sync returns 404", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "lcode-feedback-unread-test-"));
  t.after(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });
  const localStoreDir = join(tempDir, "store");
  const previousEnvBase = process.env.LCODE_FEEDBACK_API_BASE;
  delete process.env.LCODE_FEEDBACK_API_BASE;
  t.after(() => {
    if (previousEnvBase !== undefined) {
      process.env.LCODE_FEEDBACK_API_BASE = previousEnvBase;
    }
  });

  let batchSyncSupported = true;
  let remoteStatus = "已提交";
  let remoteCommentCount = 0;
  let remoteLatestReply: {
    message_id: string;
    author: string;
    is_staff: boolean;
    body: string;
    created_at: string;
    updated_at: string;
  } | null = null;
  let remoteUpdatedAt = "2027-01-01T14:03:10.000Z";
  const requestedUrls: string[] = [];

  const apiClient: ApiClient = {
    request: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      requestedUrls.push(`${method} ${url}`);

      if (method === "POST" && url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/ticket`) {
        return Response.json({
          code: 0,
          data: {
            ticket_id: "#57",
            title: "[Bug] 测试反馈",
            status: "submitted",
            external_url: "https://github.com/lemon-casino/LemonCode/issues/57",
            created_at: "2027-01-01T14:03:10.000Z",
            updated_at: "2027-01-01T14:03:10.000Z",
          },
        });
      }

      if (
        method === "POST" &&
        url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/tickets/sync`
      ) {
        if (!batchSyncSupported) {
          return Response.json({ code: 404, msg: "未找到反馈接口。" }, { status: 404 });
        }
        return Response.json({
          code: 0,
          data: {
            items: [
              {
                ticket_id: "#57",
                title: "[Bug] 测试反馈",
                status: remoteStatus,
                external_url: "https://github.com/lemon-casino/LemonCode/issues/57",
                comment_count: remoteCommentCount,
                latest_reply: remoteLatestReply,
                created_at: "2027-01-01T14:03:10.000Z",
                updated_at: remoteUpdatedAt,
              },
            ],
          },
        });
      }

      if (
        method === "GET" &&
        url === `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1/feedback/ticket/%2357`
      ) {
        return Response.json({
          code: 0,
          data: {
            ticket_id: "#57",
            title: "[Bug] 测试反馈",
            status: remoteStatus,
            external_url: "https://github.com/lemon-casino/LemonCode/issues/57",
            created_at: "2027-01-01T14:03:10.000Z",
            updated_at: remoteUpdatedAt,
          },
        });
      }

      return Response.json({ code: 404, msg: `Unexpected ${method} ${url}` }, { status: 404 });
    },
  };

  const service = createFeedbackService({
    credentialService: createStubCredentialService(),
    oauthService: stubOAuthService,
    apiClient,
    getDeviceMid: () => "device-test-57",
    localStoreDir,
    syncCooldownMs: 0,
  });

  // 本机无工单时 syncUpdates 不发任何网络请求
  const emptyUnread = await service.syncUpdates();
  assert.equal(emptyUnread.unreadCount, 0);
  assert.equal(requestedUrls.length, 0);

  const unreadEvents: Array<{ unreadCount: number; reason: string | null | undefined }> = [];
  const sub = service.onDidChangeUnread((summary) => {
    unreadEvents.push({
      unreadCount: summary.unreadCount,
      reason: summary.latestUnreadReason,
    });
  });
  t.after(() => sub.dispose());

  await service.create({
    title: "测试反馈",
    description: "测试反馈内容",
    type: "bug",
  });
  assert.equal((await service.getUnreadSummary()).unreadCount, 0);

  // 维护者回复评论 -> 触发未读（reply）
  remoteCommentCount = 1;
  remoteUpdatedAt = "2027-01-01T14:03:58.000Z";
  remoteLatestReply = {
    message_id: "8282693560",
    author: "lemon-casino",
    is_staff: true,
    body: "测试测试 ----------",
    created_at: "2027-01-01T14:03:58.000Z",
    updated_at: "2027-01-01T14:03:58.000Z",
  };
  const afterReply = await service.syncUpdates();
  assert.equal(afterReply.unreadCount, 1);
  assert.deepEqual(afterReply.unreadTicketIds, ["#57"]);
  assert.equal(afterReply.latestUnreadReason, "reply");

  const listWithReply = await service.list({ mine: true });
  assert.equal(listWithReply.items[0]?.unread, true);
  assert.equal(listWithReply.items[0]?.comment_count, 1);
  assert.equal(listWithReply.items[0]?.latest_reply?.body, "测试测试 ----------");
  assert.equal(listWithReply.items[0]?.latest_reply?.is_staff, true);

  // 用户查看后标记已读 -> 绿点清零并持久化
  const afterMarkRead = await service.markRead();
  assert.equal(afterMarkRead.unreadCount, 0);
  assert.equal(unreadEvents.at(-1)?.unreadCount, 0);

  // 重新实例化服务（模拟重启应用），再次同步无新变化时不重复亮绿点
  const restartedService = createFeedbackService({
    credentialService: createStubCredentialService(),
    oauthService: stubOAuthService,
    apiClient,
    getDeviceMid: () => "device-test-57",
    localStoreDir,
    syncCooldownMs: 0,
  });
  assert.equal((await restartedService.syncUpdates()).unreadCount, 0);

  // 维护者将状态改为「已解决」，即使非「已提交」工单后续也能继续跟踪
  remoteStatus = "已解决";
  remoteUpdatedAt = "2027-01-01T15:00:00.000Z";
  const afterResolved = await restartedService.syncUpdates();
  assert.equal(afterResolved.unreadCount, 1);
  assert.equal(afterResolved.latestUnreadReason, "status");
  await restartedService.markRead(["#57"]);
  assert.equal((await restartedService.getUnreadSummary()).unreadCount, 0);

  // 模拟旧版 Worker 尚未部署 /tickets/sync（返回 404），降级 GET /ticket/:id 后靠 updated_at 仍能通知
  batchSyncSupported = false;
  remoteUpdatedAt = "2027-01-01T16:00:00.000Z";
  const afterLegacyFallback = await restartedService.syncUpdates();
  assert.equal(afterLegacyFallback.unreadCount, 1);
  assert.equal(afterLegacyFallback.latestUnreadReason, "updated");

  // 删除未读记录后未读数归零
  await restartedService.deleteLocal("#57");
  assert.equal((await restartedService.getUnreadSummary()).unreadCount, 0);
});
