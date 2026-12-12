import { Emitter, type IDisposable } from "@lcode/rpc";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import {
  routingInvocationSchema,
  type ProviderApiRelayTarget,
  type ProviderAccountView,
  type RoutingInvocation,
  type ProviderRoutingPolicy,
} from "@lcode/shared";
import type { AuthWireProtocol } from "@lcode/provider-node";
import type { IProviderAccountService } from "./providerAccountService.js";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";
import { ProviderAccountTransport } from "./providerAccountTransport.js";
import { resolveProviderAccountRoutes } from "./providerAccountRouting.js";
import { openRemoteProviderRequest, waitForTicketRelay } from "./remoteProviderRequest.js";
import {
  defaultRemoteRoutingDiagnostics,
  projectCanonicalAuthorization,
  projectCanonicalView,
  removeRemoteChannelAccounts,
} from "./remoteProviderAccountProjection.js";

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
  readonly #now: () => number;
  readonly #monotonicNow: () => number;
  readonly #capabilities = new WeakMap<ProviderAccountRelayService, Promise<readonly string[]>>();
  readonly #transport = new ProviderAccountTransport(
    async (ticket, request, assertTicketFresh, remainingMs) => {
      const relay = ticket.apiKeyRelay
        ? this.#relay
        : await waitForTicketRelay(
            () => this.#ready,
            request.signal,
            assertTicketFresh,
            remainingMs,
          );
      const relayGeneration = this.#relayGeneration;
      if (
        !relay ||
        (ticket.apiKeyRelay && ticket.apiKeyRelay.generation !== this.#relayGeneration)
      ) {
        throw new Error("Desktop API model relay attachment changed");
      }
      const result = await openRemoteProviderRequest({
        ticket,
        request,
        relay,
        assertTicketFresh,
        remainingMs,
        isCurrent: () => relayGeneration === this.#relayGeneration && relay === this.#relay,
        wireChannelId: () => this.#wireChannelId(relay, ticket.channelId),
        capabilities: () => this.#routingCapabilities(relay),
      });
      if (result.confirmUsage)
        this.#routingRequests.set(ticket, { relay, requestId: result.requestId });
      return result.response;
    },
    async (ticket, usage) => {
      const original = this.#routingRequests.get(ticket);
      if (this.#disposed) throw new Error("owner-stale");
      if (!original) return;
      if (!original.relay.observeRoutingUsage) throw new Error("routing-capability-required");
      await original.relay.observeRoutingUsage(original.requestId, usage);
    },
    () => this.#now(),
    () => this.#monotonicNow(),
    true,
  );
  constructor(
    options: {
      readRouting?: (channel: string) => Promise<ProviderRoutingPolicy | null | undefined>;
      now?: () => number;
      monotonicNow?: () => number;
    } = {},
  ) {
    this.#now = options.now ?? Date.now;
    this.#monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.#resetReady();
  }
  #routingCapabilities(relay: ProviderAccountRelayService): Promise<readonly string[]> {
    let capabilities = this.#capabilities.get(relay);
    if (!capabilities) {
      const pending = Promise.resolve()
        .then(() => relay.getRoutingCapabilities?.() ?? [])
        .catch(() => {
          if (this.#capabilities.get(relay) === pending) this.#capabilities.delete(relay);
          return [];
        });
      this.#capabilities.set(relay, pending);
      capabilities = pending;
    }
    return capabilities;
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
      this.#capabilities.delete(service);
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
    view = projectCanonicalView(view);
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
      view = projectCanonicalView(view);
      this.#rememberChannels(view);
      return view;
    }
  }
  async #wireChannelId(service: ProviderAccountRelayService, channelId: string): Promise<string> {
    const canonical = normalizeProviderAuthChannelId(channelId);
    if (canonical !== "antigravity-cli") return canonical;
    // 旧 Host 只认识旧 wire ID；每次从当前 attachment 派生，避免重连后沿用另一 Host 的映射。
    const view = await service.getView();
    return view.channels.some((channel) => channel.id === canonical) ||
      !view.channels.some((channel) => channel.id === "agy-cli")
      ? canonical
      : "agy-cli";
  }
  startAuthorization: IProviderAccountService["startAuthorization"] = async (input) => {
    const service = await this.#ready;
    return projectCanonicalAuthorization(
      await service.startAuthorization({
        ...input,
        channelId: await this.#wireChannelId(service, input.channelId),
      }),
    );
  };
  getAuthorization: IProviderAccountService["getAuthorization"] = async (id) =>
    projectCanonicalAuthorization(await (await this.#ready).getAuthorization(id));
  completeAuthorization: IProviderAccountService["completeAuthorization"] = async (id, code) =>
    projectCanonicalAuthorization(await (await this.#ready).completeAuthorization(id, code));
  cancelAuthorization: IProviderAccountService["cancelAuthorization"] = async (id) =>
    projectCanonicalAuthorization(await (await this.#ready).cancelAuthorization(id));
  refreshModels: IProviderAccountService["refreshModels"] = async (id) =>
    projectCanonicalView(await (await this.#ready).refreshModels(id));
  checkinAccount: IProviderAccountService["checkinAccount"] = async (id) =>
    projectCanonicalView(await (await this.#ready).checkinAccount(id));
  checkinAll: IProviderAccountService["checkinAll"] = async (channel) => {
    const service = await this.#ready;
    return projectCanonicalView(
      await service.checkinAll(
        channel === undefined ? undefined : await this.#wireChannelId(service, channel),
      ),
    );
  };
  setAutomaticCheckin: IProviderAccountService["setAutomaticCheckin"] = async (id, enabled) =>
    projectCanonicalView(await (await this.#ready).setAutomaticCheckin(id, enabled));
  getQuota: IProviderAccountService["getQuota"] = async (id, force) => {
    const quota = await (await this.#ready).getQuota(id, force);
    const channelId = quota.channelId && normalizeProviderAuthChannelId(quota.channelId);
    return channelId === quota.channelId ? quota : { ...quota, channelId };
  };
  getRoutingDiagnostics: NonNullable<IProviderAccountService["getRoutingDiagnostics"]> = async (
    channel,
  ) => {
    const service = await this.#ready;
    if (!service.getRoutingDiagnostics) return defaultRemoteRoutingDiagnostics();
    return service.getRoutingDiagnostics(await this.#wireChannelId(service, channel));
  };
  removeAccount: IProviderAccountService["removeAccount"] = async (id) =>
    projectCanonicalView(await (await this.#ready).removeAccount(id));
  removeChannelAccounts: NonNullable<IProviderAccountService["removeChannelAccounts"]> = async (
    channel,
  ) => {
    const service = await this.#ready;
    return removeRemoteChannelAccounts(
      service,
      channel,
      await this.#wireChannelId(service, channel),
    );
  };
  setAccountEnabled: IProviderAccountService["setAccountEnabled"] = async (id, enabled) =>
    projectCanonicalView(await (await this.#ready).setAccountEnabled(id, enabled));
  readonly readAccounts = async () =>
    (await this.getView()).accounts.map((account) => ({
      ...account,
      models: account.models.map((model) => ({ ...model, baseURL: "https://oauth.invalid/v1" })),
    }));
  channelName(id: string): string {
    id = normalizeProviderAuthChannelId(id);
    return this.#channelNames.get(id) ?? id;
  }
  async resolveDesktopApiEgress(target: ProviderApiRelayTarget) {
    const relay = this.#relay;
    if (!relay) return undefined;
    const generation = this.#relayGeneration;
    const capabilities = await relay.getRoutingCapabilities?.().catch(() => undefined);
    if (!capabilities?.includes("desktop-api-egress-v1") || generation !== this.#relayGeneration)
      return undefined;
    const allowed = await relay.canRouteApiKey?.(target);
    if (!allowed || generation !== this.#relayGeneration) return undefined;
    return {
      ...(await this.#transport.issue(
        target.providerId,
        target.modelId,
        target.protocol,
        undefined,
        undefined,
        { target, generation },
      )),
      desktopApiRelay: true as const,
    };
  }
  async resolveRequestAuth(
    channelId: string,
    modelId: string,
    protocol?: AuthWireProtocol,
    sessionId?: string,
    routingInvocation?: RoutingInvocation,
  ) {
    // 远端先按公开目录筛资格；旧渠道若直到本机 owner 才迁移，会在 ticket 签发前被误拒绝。
    channelId = normalizeProviderAuthChannelId(channelId);
    const service = await this.#ready;
    const capabilities = await this.#routingCapabilities(service);
    if (!routingInvocation || !capabilities?.includes("single-attempt-routing-v1"))
      throw new Error("routing-capability-required");
    const validatedInvocation = routingInvocationSchema.parse(routingInvocation);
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
        validatedInvocation,
      )),
      protocol: model.protocol,
      routingFeedback: true as const,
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
