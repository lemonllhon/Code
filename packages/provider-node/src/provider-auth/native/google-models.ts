import type { AuthGrant, AuthModel } from "../driver.js";
import { joinedSignal, list, record, text, wait, type Json, type Fetcher } from "./common.js";
import { PublicCatalog } from "./catalog-metadata.js";
import { googleMetadata } from "./google-capabilities.js";
type Call = (method: string, body: Json, signal: AbortSignal, base?: string) => Promise<Json>;
type AccountCall = (
  grant: AuthGrant,
  method: string,
  body: Json,
  signal: AbortSignal,
) => Promise<Json>;
const platforms: Record<string, string> = {
  "win32-x64": "WINDOWS_AMD64",
  "darwin-arm64": "DARWIN_ARM64",
  "darwin-x64": "DARWIN_AMD64",
  "linux-x64": "LINUX_AMD64",
  "linux-arm64": "LINUX_ARM64",
};
const PROD = "https://cloudcode-pa.googleapis.com";
const definitions = [
  ["gemini-3.1-pro-preview", "Gemini 3.1 Pro Preview"],
  ["gemini-3-pro-preview", "Gemini 3 Pro Preview"],
  ["gemini-3-flash-preview", "Gemini 3 Flash Preview"],
  ["gemini-3.8-flash", "Gemini 3.8 Flash"],
  ["gemini-3.5-flash", "Gemini 3.5 Flash"],
  ["gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite"],
  ["gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite"],
  ["gemini-2.5-pro", "Gemini 2.5 Pro"],
  ["gemini-2.5-flash", "Gemini 2.5 Flash"],
  ["gemini-2.5-flash-lite", "Gemini 2.5 Flash Lite"],
] as const;
export async function resolveGoogleProject(
  grant: AuthGrant,
  call: Call,
  signal: AbortSignal,
): Promise<AuthGrant> {
  const want = text(grant.projectId);
  const metadata: Json = {
    ideType: "IDE_UNSPECIFIED",
    platform: "PLATFORM_UNSPECIFIED",
    pluginType: "GEMINI",
    ...(want ? { duetProject: want } : {}),
  };
  const load = await call(
    "loadCodeAssist",
    { metadata, ...(want ? { cloudaicompanionProject: want } : {}) },
    signal,
    PROD,
  );
  const projectOf = (value: unknown) => text(value) || text(record(value).id);
  const current = record(load.currentTier),
    paid = record(load.paidTier);
  let project = projectOf(load.cloudaicompanionProject);
  let plan = text(paid.name) || text(current.name),
    tier = text(current.id);
  if (load.currentTier) {
    project ||= want;
    if (!project) throw new Error("This Code Assist plan requires a Google Cloud project ID");
  }
  if (!load.currentTier) {
    const tiers = list(load.allowedTiers).map(record),
      selected = tiers.find((t) => t.isDefault === true) || tiers[0] || {};
    tier = text(selected.id) || "free-tier";
    if (selected.userDefinedCloudaicompanionProject === true && !want)
      throw new Error("This Code Assist plan requires a Google Cloud project ID");
    const body = {
      tierId: tier,
      metadata,
      ...(tier !== "free-tier" && want ? { cloudaicompanionProject: want } : {}),
    };
    const bounded = joinedSignal(signal, AbortSignal.timeout(30_000));
    for (let attempt = 0; attempt < 15; attempt++) {
      const result = await call("onboardUser", body, bounded, PROD);
      if (result.done === true) {
        project = projectOf(record(result.response).cloudaicompanionProject) || want;
        break;
      }
      await wait(2000, bounded);
    }
    plan ||= text(selected.name);
  }
  if (!project)
    throw new Error(
      "Google has not provisioned Code Assist for this account; supply a project or finish setup in its app",
    );
  return { ...grant, projectId: project, projectReady: true, tier, paidTier: text(paid.id), plan };
}

export class GoogleModels {
  private experiments?: { key: string; at: number; flags: Map<number, boolean> };
  private readonly metadata: PublicCatalog;
  fellBack = false;
  constructor(
    private readonly call: AccountCall,
    request?: Fetcher,
  ) {
    this.metadata = new PublicCatalog(request);
  }
  private get baseURL() {
    return PROD + "/v1";
  }
  private async flags(grant: AuthGrant, signal: AbortSignal): Promise<Map<number, boolean>> {
    const key = text(grant.refresh) + "\0" + text(grant.projectId);
    if (this.experiments?.key === key && Date.now() - this.experiments.at < 3600000)
      return this.experiments.flags;
    let flags = new Map<number, boolean>();
    try {
      const response = await this.call(
        grant,
        "listExperiments",
        {
          project: grant.projectId,
          metadata: {
            ideName: "IDE_UNSPECIFIED",
            pluginType: "GEMINI",
            ideVersion: "0.61.0",
            platform: platforms[`${process.platform}-${process.arch}`] || "PLATFORM_UNSPECIFIED",
            updateChannel: "stable",
            duetProject: grant.projectId,
          },
        },
        signal,
      );
      flags = new Map(
        list(response.flags).map((value) => {
          const flag = record(value);
          return [Number(flag.flagId), flag.boolValue === true];
        }),
      );
    } catch {
      signal.throwIfAborted();
    }
    this.experiments = { key, at: Date.now(), flags };
    return flags;
  }
  private shown(id: string, flags: Map<number, boolean>): string {
    if (["gemini-3-flash", "gemini-3.5-flash", "gemini-3.8-flash"].includes(id))
      return flags.get(45842815) ? "gemini-3.8-flash" : "gemini-3.5-flash";
    if (["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"].includes(id))
      return flags.get(45827489) ? "gemini-3.5-flash-lite" : "gemini-3.1-flash-lite";
    return id;
  }
  async wire(grant: AuthGrant, model: string, signal: AbortSignal): Promise<string> {
    const f = await this.flags(grant, signal);
    if (["gemini-3.5-flash", "gemini-3-flash", "gemini-3.8-flash"].includes(model))
      return f.get(45842815) ? "gemini-3.8-flash" : "gemini-3-flash";
    if (["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"].includes(model))
      return f.get(45827489) ? "gemini-3.5-flash-lite" : "gemini-3.1-flash-lite";
    return model;
  }
  async models(grant: AuthGrant, signal: AbortSignal): Promise<readonly AuthModel[]> {
    const { data: metadata } = await this.metadata.read(signal);
    const raw = await this.call(grant, "retrieveUserQuota", { project: grant.projectId }, signal),
      f = await this.flags(grant, signal);
    const preview = list(raw.buckets).some((b) => text(record(b).modelId).includes("-preview"));
    const skip: Record<string, boolean> = {
      "gemini-3.1-pro-preview": !f.get(45760185) || !preview || !!f.get(45768879),
      "gemini-3-pro-preview": !!f.get(45760185) || !preview || !!f.get(45768879),
      "gemini-3-flash-preview": !preview,
      "gemini-3.8-flash": !f.get(45842815),
      "gemini-3.5-flash": !!f.get(45842815),
      "gemini-3.5-flash-lite": !f.get(45827489),
      "gemini-3.1-flash-lite": !!f.get(45827489),
      "gemini-2.5-pro": !!f.get(45768879),
      "gemini-2.5-flash": !!f.get(45842815),
    };
    return definitions
      .filter(([id]) => !skip[id])
      .map(([id, name]) => ({
        id,
        name,
        protocol: "anthropic-messages",
        baseURL: this.baseURL,
        ...googleMetadata(id, metadata),
        images: true,
        inputModalities: ["text", "image"],
      }));
  }
  async quota(grant: AuthGrant, signal: AbortSignal): Promise<Json> {
    const plan = text(grant.plan);
    const raw = await this.call(grant, "retrieveUserQuota", { project: grant.projectId }, signal),
      flags = await this.flags(grant, signal);
    return {
      ...raw,
      buckets: list(raw.buckets).map((value) => {
        const bucket = record(value);
        return { ...bucket, modelId: this.shown(text(bucket.modelId), flags) };
      }),
      ...(plan ? { plan } : {}),
    };
  }
}
