import { randomUUID } from "node:crypto";
import { Emitter, type IDisposable } from "@lcode/rpc";
import {
  providerAccountRelayHeadSchema,
  providerAccountRelayChunkSchema,
  type ProviderAccountView,
  type RoutingInvocation,
  type ProviderRoutingPolicy,
} from "@lcode/shared";
import type { AuthWireProtocol } from "@lcode/provider-node";
import type { IProviderAccountService } from "./providerAccountService.js";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";
import { ProviderAccountTransport } from "./providerAccountTransport.js";
import { resolveProviderAccountRoutes } from "./providerAccountRouting.js";

/** 远端只派生公开模型与本机 owner 的调用能力；不创建第二份 OAuth 凭据。 */
export class RemoteProviderAccounts implements IProviderAccountService {
  readonly #emitter = new Emitter<ProviderAccountView>();
  readonly onDidChange = this.#emitter.event;
  #ready!: Promise<ProviderAccountRelayService>;
  #resolve!: (service: ProviderAccountRelayService) => void;
  #reject!: (error: Error) => void;
  readonly #attachments = new Map<ProviderAccountRelayService, IDisposable>();
  #relay?: ProviderAccountRelayService;
  #relayGeneration = 0;
  #viewEpoch = 0;
  #disposed = false;
  readonly #channelNames = new Map<string, string>();
  readonly #routingRequests = new WeakMap<
    object,
    { relay: ProviderAccountRelayService; requestId: string }
  >();
  readonly #transport = new ProviderAccountTransport(
    async (ticket, request) => {
      const relay = await this.#waitForRelay(request.signal);
      const requestId = randomUUID();
      const cancel = () => {
        void relay.cancel(requestId).catch(() => {});
      };
      const cleanup = () => request.signal.removeEventListener("abort", cancel);
      request.signal.throwIfAborted();
      request.signal.addEventListener("abort", cancel, { once: true });
      try {
        const body = Buffer.from(await request.arrayBuffer()).toString("base64");
        request.signal.throwIfAborted();
        const headers: Record<string, string> = {};
        for (const name of ["anthropic-version", "anthropic-beta", "accept"]) {
          const value = request.headers.get(name);
          if (value) headers[name] = value;
        }
        const head = providerAccountRelayHeadSchema.parse(
          await relay.open({
            requestId,
            channelId: ticket.channelId,
            modelId: ticket.modelId,
            protocol: ticket.protocol,
            ...(ticket.sessionId ? { sessionId: ticket.sessionId } : {}),
            ...(ticket.routingInvocation ? { routingInvocation: ticket.routingInvocation } : {}),
            body,
            headers,
          }),
        );
        if (head.headers["x-zcode-routing-strategy"])
          this.#routingRequests.set(ticket, { relay, requestId });
        request.signal.throwIfAborted();
        if ([204, 205, 304].includes(head.status)) {
          cleanup();
          await relay.cancel(requestId);
          return new Response(null, head);
        }
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const chunk = providerAccountRelayChunkSchema.parse(await relay.read(requestId));
              request.signal.throwIfAborted();
              if (chunk.done) {
                cleanup();
                controller.close();
              } else controller.enqueue(Buffer.from(chunk.data, "base64"));
            } catch {
              cleanup();
              cancel();
              controller.error(new Error("OAuth relay response unavailable"));
            }
          },
          cancel() {
            cleanup();
            cancel();
          },
        });
        return new Response(stream, head);
      } catch {
        cleanup();
        cancel();
        throw new Error("OAuth relay model request failed");
      }
    },
    async (ticket, usage) => {
      const original = this.#routingRequests.get(ticket);
      if (this.#disposed) throw new Error("owner-stale");
      if (!original) return;
      if (!original.relay.observeRoutingUsage) throw new Error("routing-capability-required");
      await original.relay.observeRoutingUsage(original.requestId, usage);
    },
  );
  constructor(
    private readonly options: {
      readRouting?: (channel: string) => Promise<ProviderRoutingPolicy | null | undefined>;
    } = {},
  ) {
    this.#resetReady();
  }
  #waitForRelay(signal: AbortSignal): Promise<ProviderAccountRelayService> {
    return new Promise((resolve, reject) => {
      const abort = () => {
        signal.removeEventListener("abort", abort);
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void this.#ready.then(
        (relay) => {
          signal.removeEventListener("abort", abort);
          resolve(relay);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });
  }
  #resetReady(): void {
    this.#ready = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    void this.#ready.catch(() => {});
  }
  attach(service: ProviderAccountRelayService): () => void {
    if (this.#disposed || this.#attachments.has(service))
      throw new Error("OAuth relay attachment unavailable");
    this.#attachments.set(
      service,
      service.onDidChange((view) => {
        if (!this.#disposed && this.#relay === service) this.#publishView(view);
      }),
    );
    this.#useRelay(service);
    let attached = true;
    return () => {
      if (!attached) return;
      attached = false;
      this.#attachments.get(service)?.dispose();
      this.#attachments.delete(service);
      if (this.#relay !== service || this.#disposed) return;
      const remaining = [...this.#attachments.keys()].at(-1);
      if (remaining) this.#useRelay(remaining);
      else {
        this.#relay = undefined;
        this.#relayGeneration++;
        this.#resetReady();
      }
    };
  }
  #useRelay(service: ProviderAccountRelayService): void {
    this.#relay = service;
    const generation = ++this.#relayGeneration;
    const epoch = this.#viewEpoch;
    // New operations use the latest attachment; open streams retain their owner.
    this.#resolve(service);
    this.#ready = Promise.resolve(service);
    // A fresh subscription does not replay account changes made while offline.
    void Promise.resolve()
      .then(() => service.getView())
      .then((view) => {
        if (!this.#disposed && this.#relayGeneration === generation && this.#viewEpoch === epoch)
          this.#publishView(view);
      })
      .catch(() => {});
  }
  #rememberChannels(view: ProviderAccountView): void {
    this.#channelNames.clear();
    for (const channel of view.channels) this.#channelNames.set(channel.id, channel.name);
  }
  #publishView(view: ProviderAccountView): void {
    this.#viewEpoch++;
    this.#rememberChannels(view);
    this.#emitter.fire(view);
  }
  async getView(): Promise<ProviderAccountView> {
    for (;;) {
      if (this.#disposed) throw new Error("OAuth relay closed");
      const service = await this.#ready;
      const generation = this.#relayGeneration;
      const epoch = this.#viewEpoch;
      if (this.#disposed) throw new Error("OAuth relay closed");
      if (service !== this.#relay) continue;
      let view: ProviderAccountView;
      try {
        view = await service.getView();
      } catch (error) {
        if (!this.#disposed && generation !== this.#relayGeneration) continue;
        throw error;
      }
      if (this.#disposed) throw new Error("OAuth relay closed");
      if (generation !== this.#relayGeneration || epoch !== this.#viewEpoch) continue;
      this.#rememberChannels(view);
      return view;
    }
  }
  startAuthorization: IProviderAccountService["startAuthorization"] = async (input) =>
    (await this.#ready).startAuthorization(input);
  getAuthorization: IProviderAccountService["getAuthorization"] = async (id) =>
    (await this.#ready).getAuthorization(id);
  completeAuthorization: IProviderAccountService["completeAuthorization"] = async (id, code) =>
    (await this.#ready).completeAuthorization(id, code);
  cancelAuthorization: IProviderAccountService["cancelAuthorization"] = async (id) =>
    (await this.#ready).cancelAuthorization(id);
  refreshModels: IProviderAccountService["refreshModels"] = async (id) =>
    (await this.#ready).refreshModels(id);
  checkinAccount: IProviderAccountService["checkinAccount"] = async (id) =>
    (await this.#ready).checkinAccount(id);
  checkinAll: IProviderAccountService["checkinAll"] = async (channel) =>
    (await this.#ready).checkinAll(channel);
  setAutomaticCheckin: IProviderAccountService["setAutomaticCheckin"] = async (id, enabled) =>
    (await this.#ready).setAutomaticCheckin(id, enabled);
  getQuota: IProviderAccountService["getQuota"] = async (id, force) =>
    (await this.#ready).getQuota(id, force);
  removeAccount: IProviderAccountService["removeAccount"] = async (id) =>
    (await this.#ready).removeAccount(id);
  setAccountEnabled: IProviderAccountService["setAccountEnabled"] = async (id, enabled) =>
    (await this.#ready).setAccountEnabled(id, enabled);
  readonly readAccounts = async () =>
    (await this.getView()).accounts.map((account) => ({
      ...account,
      models: account.models.map((model) => ({ ...model, baseURL: "https://oauth.invalid/v1" })),
    }));
  channelName(id: string): string {
    return this.#channelNames.get(id) ?? id;
  }
  async resolveRequestAuth(
    channelId: string,
    modelId: string,
    protocol?: AuthWireProtocol,
    sessionId?: string,
    routingInvocation?: RoutingInvocation,
  ) {
    const service = await this.#ready;
    const capabilities = await service
      .getRoutingCapabilities?.()
      .catch((): readonly string[] => []);
    if (!routingInvocation || !capabilities?.includes("single-attempt-routing-v1"))
      throw new Error("routing-capability-required");
    // 手动模型与目录内模型复用本机路由规则，不能在远端再维护一套账号资格判断。
    const model = resolveProviderAccountRoutes(
      await this.readAccounts(),
      channelId,
      modelId,
      protocol,
    )[0]?.model;
    if (!model) throw new Error("No authorized account supports this model");
    return {
      ...(await this.#transport.issue(
        channelId,
        modelId,
        model.protocol,
        sessionId,
        capabilities?.includes("single-attempt-routing-v1") ? routingInvocation : undefined,
      )),
      protocol: model.protocol,
      ...(routingInvocation && capabilities?.includes("single-attempt-routing-v1")
        ? { routingFeedback: true as const }
        : {}),
    };
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#reject(new Error("OAuth relay closed"));
    for (const subscription of this.#attachments.values()) subscription.dispose();
    this.#attachments.clear();
    this.#relay = undefined;
    this.#transport.dispose();
    this.#emitter.dispose();
  }
}
