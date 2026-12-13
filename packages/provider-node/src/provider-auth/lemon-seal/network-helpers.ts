import { readFile } from "node:fs/promises";
import { getCACertificates } from "node:tls";
import { isNetworkProxyUrl, normalizeNetworkProxyUrl } from "@lcode/shared/network-proxy";
import type { HostApiNetworkOptions } from "../../provider-network.js";
import type { AuthDriverContext } from "../driver.js";

export function normalizeConfiguredProxy(options: HostApiNetworkOptions | undefined): string {
  if (!options) return "";
  if ((options.noProxy ?? "").split(/[\s,]+/).some((rule) => rule.trim() === "*")) {
    return "";
  }
  const raw =
    options.httpProxy?.trim() ||
    (!options.forceDirect
      ? (
          process.env.HTTPS_PROXY ||
          process.env.https_proxy ||
          process.env.ALL_PROXY ||
          process.env.all_proxy ||
          process.env.HTTP_PROXY ||
          process.env.http_proxy ||
          ""
        ).trim()
      : "");
  if (!raw) return "";
  const candidate = /^\w[\w+.-]*:\/\//u.test(raw) ? raw : `http://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (!isNetworkProxyUrl(parsed.href)) return "";
    return normalizeNetworkProxyUrl(parsed.href);
  } catch {
    return "";
  }
}

export class CaBundleCache {
  #key = "";
  #bytes: Uint8Array = new Uint8Array(0);

  async resolve(options: HostApiNetworkOptions | undefined): Promise<Uint8Array> {
    const certPath = options?.caCertPath?.trim() || "";
    const sysCa = Boolean(options?.useSystemCa);
    if (!certPath && !sysCa) return new Uint8Array(0);

    const cacheKey = `${sysCa ? "1" : "0"}:${certPath}`;
    if (cacheKey === this.#key) return this.#bytes;

    const pems: string[] = [...getCACertificates("default")];
    if (sysCa) {
      pems.push(...getCACertificates("system"));
    }
    if (certPath) {
      pems.push(await readFile(certPath, "utf8"));
    }
    this.#key = cacheKey;
    this.#bytes = Buffer.from(pems.join("\n"), "utf8");
    return this.#bytes;
  }
}

export function hydrateWorkerError(serialized: Record<string, unknown> | undefined): Error {
  const msg =
    typeof serialized?.message === "string" && serialized.message
      ? serialized.message
      : "Provider request failed";
  if (serialized?.name === "AbortError") {
    return new DOMException(msg, "AbortError");
  }
  const err = new Error(msg) as Error & Record<string, unknown>;
  for (const field of [
    "name",
    "httpStatus",
    "signIn",
    "code",
    "errorType",
    "errorCode",
    "param",
    "retryAfter",
  ]) {
    if (serialized?.[field] !== undefined) {
      err[field] = serialized[field];
    }
  }
  return err;
}

export function projectSerializableContext(context: AuthDriverContext) {
  return {
    quotaPrintOnly: context.quotaPrintOnly,
    routingSingleAttempt: context.routingSingleAttempt,
    connectionId: context.connectionId,
    requestModel: context.requestModel,
    requestSessionKey: context.requestSessionKey,
    requestWorkspaceKey: context.requestWorkspaceKey,
    requestTurnKey: context.requestTurnKey,
    allowDetachedToolContinuation: context.allowDetachedToolContinuation,
  };
}
