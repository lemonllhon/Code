import assert from "node:assert/strict";
import test from "node:test";
import type {
  Logger,
  ProjectId,
  SessionId,
  SessionStorePort,
  TraceContext,
} from "@lcode/contracts";
import type { AgentRuntime } from "@lcode/core";
import { createSessionFacade } from "./session-facade.js";

function createDeferred(): { promise: Promise<void>; resolve(): void } {
  let resolvePromise!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

test("session close starts resource shutdown but keeps the store open until actor disposal settles", async () => {
  const actorDispose = createDeferred();
  const browserClose = createDeferred();
  const order: string[] = [];
  const runtime = {
    beginShutdown: () => {
      order.push("begin_shutdown");
    },
    closeBrowserSession: async () => {
      order.push("browser_close_started");
      await browserClose.promise;
      order.push("browser_close_settled");
    },
    drainMemoryExtractions: async () => {
      order.push("memory_drained");
    },
    retainSessionStoreDependentCloseWork: () => undefined,
    drainSessionStoreDependentCloseWork: async () => {
      order.push("actor_dispose_started");
      await actorDispose.promise;
      order.push("actor_dispose_settled");
    },
  } as unknown as AgentRuntime;
  const sessionStore = {
    close: () => {
      order.push("store_closed");
    },
  } as unknown as SessionStorePort;
  const logger = {
    debug: () => undefined,
    error: () => undefined,
    info: () => undefined,
    warn: () => undefined,
  } as unknown as Logger;
  const facade = createSessionFacade({
    configResult: { config: { ui: { locale: "en-US", theme: "system" } } } as never,
    configuredMcpServers: {},
    executionPort: {} as never,
    logger,
    loggerFactory: {} as never,
    ownsExecutionPort: false,
    ownsMcpPort: false,
    ownsSessionStore: true,
    prepareResume: async () => undefined,
    prepareUserExecutionBoundary: async () => undefined,
    projectID: "project-close-order" as ProjectId,
    providerRegistry: {} as never,
    resolveUiLocale: () => "en-US",
    runtime,
    sessionId: "session-close-order" as SessionId,
    sessionResourceCloseTimeoutMs: 1,
    sessionStore,
    traceContext: {} as TraceContext,
    untrustedProjectMcpServers: new Set(),
    workingDirectory: ".",
  });

  assert.ok(facade.close);
  const closing = facade.close();
  await new Promise<void>((resolve) => setTimeout(resolve, 10));

  assert.equal(order.includes("browser_close_started"), true);
  assert.equal(order.includes("store_closed"), false);

  actorDispose.resolve();
  await closing;

  assert.ok(order.indexOf("begin_shutdown") < order.indexOf("browser_close_started"));
  assert.ok(order.indexOf("browser_close_started") < order.indexOf("actor_dispose_settled"));
  assert.ok(order.indexOf("actor_dispose_settled") < order.indexOf("store_closed"));
  browserClose.resolve();
});

test("session close does not close the store when durable drain fails after a pending sibling", async () => {
  const sibling = createDeferred();
  const drainStarted = createDeferred();
  let storeClosed = false;
  const runtime = {
    beginShutdown: () => undefined,
    closeBrowserSession: async () => undefined,
    drainMemoryExtractions: async () => undefined,
    drainSessionStoreDependentCloseWork: async () => {
      drainStarted.resolve();
      await sibling.promise;
      throw new Error("durable close failed");
    },
    retainSessionStoreDependentCloseWork: () => undefined,
  } as unknown as AgentRuntime;
  const sessionStore = {
    close: () => {
      storeClosed = true;
    },
  } as unknown as SessionStorePort;
  const logger = {
    debug: () => undefined,
    error: () => undefined,
    info: () => undefined,
    warn: () => undefined,
  } as unknown as Logger;
  const facade = createSessionFacade({
    configResult: { config: { ui: { locale: "en-US", theme: "system" } } } as never,
    configuredMcpServers: {},
    executionPort: {} as never,
    logger,
    loggerFactory: {} as never,
    ownsExecutionPort: false,
    ownsMcpPort: false,
    ownsSessionStore: true,
    prepareResume: async () => undefined,
    prepareUserExecutionBoundary: async () => undefined,
    projectID: "project-close-failure" as ProjectId,
    providerRegistry: {} as never,
    resolveUiLocale: () => "en-US",
    runtime,
    sessionId: "session-close-failure" as SessionId,
    sessionStore,
    traceContext: {} as TraceContext,
    untrustedProjectMcpServers: new Set(),
    workingDirectory: ".",
  });

  assert.ok(facade.close);
  const closing = facade.close();
  await drainStarted.promise;
  assert.equal(storeClosed, false);

  sibling.resolve();
  await assert.rejects(closing, /durable close failed/);
  assert.equal(storeClosed, false);
});

test("session close drains work retained by timed-out browser and execution closes", async () => {
  const modelClose = createDeferred();
  const browserWriter = createDeferred();
  const executionWriter = createDeferred();
  const pending = new Set<Promise<void>>();
  let storeClosed = false;
  const retain = (work: Promise<void>): void => {
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => undefined,
    );
  };
  const runtime = {
    beginShutdown: () => undefined,
    closeBrowserSession: () => {
      retain(browserWriter.promise);
      return new Promise<void>(() => undefined);
    },
    drainMemoryExtractions: async () => undefined,
    drainSessionStoreDependentCloseWork: async () => {
      while (pending.size > 0) await Promise.allSettled(pending);
    },
    retainSessionStoreDependentCloseWork: retain,
  } as unknown as AgentRuntime;
  const sessionStore = {
    close: () => {
      storeClosed = true;
    },
  } as unknown as SessionStorePort;
  const logger = {
    debug: () => undefined,
    error: () => undefined,
    info: () => undefined,
    warn: () => undefined,
  } as unknown as Logger;
  const facade = createSessionFacade({
    closeModelAdapter: () => modelClose.promise,
    configResult: { config: { ui: { locale: "en-US", theme: "system" } } } as never,
    configuredMcpServers: {},
    executionPort: {
      close: () => {
        retain(executionWriter.promise);
        return new Promise<void>(() => undefined);
      },
    } as never,
    logger,
    loggerFactory: {} as never,
    ownsExecutionPort: true,
    ownsMcpPort: false,
    ownsSessionStore: true,
    prepareResume: async () => undefined,
    prepareUserExecutionBoundary: async () => undefined,
    projectID: "project-close-retained-resource" as ProjectId,
    providerRegistry: {} as never,
    resolveUiLocale: () => "en-US",
    runtime,
    sessionId: "session-close-retained-resource" as SessionId,
    sessionResourceCloseTimeoutMs: 1,
    sessionStore,
    traceContext: {} as TraceContext,
    untrustedProjectMcpServers: new Set(),
    workingDirectory: ".",
  });

  assert.ok(facade.close);
  const closing = facade.close();
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  assert.equal(pending.size, 3);
  assert.equal(storeClosed, false);

  browserWriter.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(storeClosed, false, "execution-owned writer must also keep the store open");
  executionWriter.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(storeClosed, false, "model network cleanup must settle before store closure");
  modelClose.resolve();
  await closing;
  assert.equal(storeClosed, true);
});

test("session close logs execd.session.stats before closing executionPort when daemon was used", async () => {
  const order: string[] = [];
  const infoEvents: Array<{ msg: string; ctx?: Record<string, unknown> }> = [];
  const runtime = {
    beginShutdown: () => undefined,
    closeBrowserSession: async () => undefined,
    drainMemoryExtractions: async () => undefined,
    drainSessionStoreDependentCloseWork: async () => undefined,
    retainSessionStoreDependentCloseWork: () => undefined,
  } as unknown as AgentRuntime;
  const logger = {
    debug: () => undefined,
    error: () => undefined,
    info: (msg: string, ctx?: Record<string, unknown>) => {
      infoEvents.push({ msg, ctx });
    },
    warn: () => undefined,
  } as unknown as Logger;
  const facade = createSessionFacade({
    configResult: { config: { ui: { locale: "en-US", theme: "system" } } } as never,
    configuredMcpServers: {},
    executionPort: {
      getDaemonStats: async () => {
        order.push("stats");
        return {
          hostMemoryBytes: 16 * 1024 ** 3,
          vfsEnabled: true,
          vfsMaxBytes: 64 * 1024 * 1024,
          vfsTotalBytes: 4096,
          vfsCachedFiles: 3,
          vfsCachedTrees: 1,
          vfsMaxTrees: 64,
          vfsCachedOutlines: 1,
          vfsMaxOutlines: 512,
          vfsGeneration: 2,
          fileHits: 10,
          fileMisses: 2,
          treeHits: 4,
          treeMisses: 1,
          outlineHits: 1,
          outlineMisses: 1,
          invalidations: 0,
          builtinRuns: 5,
          hybridPrefixRuns: 0,
          externalRuns: 1,
          batchRuns: 0,
          outlineRuns: 2,
          symbolSearchRuns: 0,
          vfsGlobRuns: 3,
          vfsGrepRuns: 4,
        };
      },
      close: async () => {
        order.push("close");
      },
    } as never,
    logger,
    loggerFactory: {} as never,
    ownsExecutionPort: true,
    ownsMcpPort: false,
    ownsSessionStore: false,
    prepareResume: async () => undefined,
    prepareUserExecutionBoundary: async () => undefined,
    projectID: "project-close-execd-stats" as ProjectId,
    providerRegistry: {} as never,
    resolveUiLocale: () => "en-US",
    runtime,
    sessionId: "session-close-execd-stats" as SessionId,
    sessionStore: {} as SessionStorePort,
    traceContext: {} as TraceContext,
    untrustedProjectMcpServers: new Set(),
    workingDirectory: ".",
  });

  await facade.close!();
  assert.deepEqual(order, ["stats", "close"]);
  const statsLog = infoEvents.find((entry) => entry.ctx?.event === "execd.session.stats");
  assert.ok(statsLog, "expected execd.session.stats log event");
  assert.equal(statsLog.ctx?.builtinRuns, 5);
  assert.equal(statsLog.ctx?.vfsGrepRuns, 4);
});
