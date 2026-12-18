import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import type { ApiClient, ApiRequestInit } from "@lcode/shared";

export interface FeedbackUploadProgressEvent {
  uploadedBytes: number;
  totalBytes: number;
}

export interface FeedbackUploadCredentialResponse {
  attachment_id: string;
  max_size: number;
  mode?: "direct-put" | "noop" | "oss-post";
  upload_url?: string;
  headers?: Record<string, string>;
  callback?: {
    url: string;
    body: string;
    content_type: string;
  };
  oss?: {
    host: string;
    path: string;
    policy: string;
    x_oss_signature: string;
    x_oss_signature_version: string;
    x_oss_credential: string;
    x_oss_security_token: string;
    x_oss_date: string;
  };
}

export class FeedbackUploadCanceledError extends Error {
  constructor() {
    super("Feedback upload canceled");
    this.name = "FeedbackUploadCanceledError";
  }
}

export async function uploadFeedbackAttachmentByCredential(params: {
  apiClient: ApiClient;
  credential: FeedbackUploadCredentialResponse;
  filePath: string;
  filename: string;
  contentType: string;
  size: number;
  onUploadProgress?: (event: FeedbackUploadProgressEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  if (params.signal?.aborted) {
    throw new FeedbackUploadCanceledError();
  }

  if (params.credential.mode === "noop") {
    params.onUploadProgress?.({ uploadedBytes: params.size, totalBytes: params.size });
    return;
  }

  if (params.credential.mode === "direct-put" && params.credential.upload_url) {
    await uploadDirectPutViaApiClient({
      apiClient: params.apiClient,
      uploadUrl: params.credential.upload_url,
      extraHeaders: params.credential.headers ?? {},
      filePath: params.filePath,
      contentType: params.contentType,
      size: params.size,
      onUploadProgress: params.onUploadProgress,
      signal: params.signal,
    });
    return;
  }

  if (params.credential.oss && params.credential.callback) {
    await uploadOssForm(params.credential, params.filePath, params.filename, params.contentType, {
      size: params.size,
      onUploadProgress: params.onUploadProgress,
      signal: params.signal,
    });
    return;
  }

  throw new Error("Unsupported feedback attachment upload credential format");
}

async function uploadDirectPutViaApiClient(params: {
  apiClient: ApiClient;
  uploadUrl: string;
  extraHeaders: Record<string, string>;
  filePath: string;
  contentType: string;
  size: number;
  onUploadProgress?: (event: FeedbackUploadProgressEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  if (params.signal?.aborted) {
    throw new FeedbackUploadCanceledError();
  }
  const nodeReadStream = createReadStream(params.filePath);
  let uploadedBytes = 0;
  const abortListener = () => {
    nodeReadStream.destroy(new FeedbackUploadCanceledError());
  };
  params.signal?.addEventListener("abort", abortListener, { once: true });

  try {
    const progressTransform = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        uploadedBytes += chunk.byteLength;
        params.onUploadProgress?.({
          uploadedBytes: Math.min(uploadedBytes, params.size),
          totalBytes: params.size,
        });
        controller.enqueue(chunk);
      },
    });
    const bodyStream = Readable.toWeb(nodeReadStream).pipeThrough(progressTransform);
    const requestInit: ApiRequestInit & { duplex: "half" } = {
      method: "PUT",
      headers: {
        ...params.extraHeaders,
        "Content-Type": params.contentType,
        "Content-Length": String(params.size),
      },
      body: bodyStream,
      duplex: "half",
      signal: params.signal,
    };

    const response = await params.apiClient.request(params.uploadUrl, requestInit);
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Attachment upload failed: HTTP ${response.status}${errorText ? `: ${errorText}` : ""}`,
      );
    }
    params.onUploadProgress?.({ uploadedBytes: params.size, totalBytes: params.size });
  } catch (error) {
    if (params.signal?.aborted || error instanceof FeedbackUploadCanceledError) {
      throw new FeedbackUploadCanceledError();
    }
    throw error;
  } finally {
    params.signal?.removeEventListener("abort", abortListener);
    if (!nodeReadStream.destroyed) {
      nodeReadStream.destroy();
    }
  }
}

async function uploadOssForm(
  credential: FeedbackUploadCredentialResponse,
  filePath: string,
  filename: string,
  contentType: string,
  options: {
    size: number;
    onUploadProgress?: (event: FeedbackUploadProgressEvent) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const oss = credential.oss!;
    const uploadUrl = new URL(oss.host);
    const requestImpl = uploadUrl.protocol === "https:" ? httpsRequest : httpRequest;
    const boundary = `----lcode-feedback-${randomUUID()}`;
    const fields = buildOssFormFields(credential);
    const fieldBuffers = fields.map(([name, value]) => createMultipartField(boundary, name, value));
    const fileHeader = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${escapeMultipartValue(filename)}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    );
    const closing = Buffer.from(`\r\n--${boundary}--\r\n`);
    const contentLength =
      fieldBuffers.reduce((total, buffer) => total + buffer.byteLength, 0) +
      fileHeader.byteLength +
      options.size +
      closing.byteLength;
    let uploadedBytes = 0;
    let settled = false;
    let stream: ReturnType<typeof createReadStream> | null = null;

    if (options.signal?.aborted) {
      reject(new FeedbackUploadCanceledError());
      return;
    }

    const req = requestImpl(
      uploadUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": String(contentLength),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on("end", () => {
          if (settled) return;
          settled = true;
          const statusCode = response.statusCode ?? 0;
          if (statusCode < 200 || statusCode >= 300) {
            const body = Buffer.concat(chunks).toString("utf8");
            reject(new Error(`OSS upload failed: HTTP ${statusCode}${body ? `: ${body}` : ""}`));
            return;
          }
          options.onUploadProgress?.({ uploadedBytes: options.size, totalBytes: options.size });
          resolve();
        });
      },
    );

    const abortUpload = () => {
      if (settled) return;
      settled = true;
      const error = new FeedbackUploadCanceledError();
      stream?.destroy(error);
      req.destroy(error);
      reject(error);
    };
    options.signal?.addEventListener("abort", abortUpload, { once: true });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(options.signal?.aborted ? new FeedbackUploadCanceledError() : error);
    });

    for (const buffer of fieldBuffers) req.write(buffer);
    req.write(fileHeader);
    stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      stream?.pause();
      uploadedBytes += Buffer.byteLength(chunk);
      options.onUploadProgress?.({
        uploadedBytes: Math.min(uploadedBytes, options.size),
        totalBytes: options.size,
      });
      const canContinue = req.write(chunk, () => {
        if (stream && !stream.destroyed) stream.resume();
      });
      if (!canContinue) {
        req.once("drain", () => {
          if (stream && !stream.destroyed) stream.resume();
        });
      }
    });
    stream.on("error", (error) => req.destroy(error));
    stream.on("end", () => {
      req.write(closing);
      req.end();
    });
  });
}

function buildOssFormFields(credential: FeedbackUploadCredentialResponse): Array<[string, string]> {
  const oss = credential.oss!;
  const callback = credential.callback!;
  const encodedCallback = Buffer.from(
    JSON.stringify({
      callbackUrl: callback.url,
      callbackBody: callback.body,
      callbackBodyType: callback.content_type,
    }),
    "utf-8",
  ).toString("base64");
  const fields: Array<[string, string]> = [
    ["key", oss.path],
    ["policy", oss.policy],
    ["x-oss-signature", oss.x_oss_signature],
    ["x-oss-signature-version", oss.x_oss_signature_version],
    ["x-oss-credential", oss.x_oss_credential],
    ["x-oss-security-token", oss.x_oss_security_token],
    ["x-oss-date", oss.x_oss_date],
    ["callback", encodedCallback],
    ["success_action_status", "200"],
  ];
  return fields.filter(([, value]) => value);
}

function createMultipartField(boundary: string, name: string, value: string): Buffer {
  return Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${escapeMultipartValue(name)}"\r\n\r\n` +
      `${value}\r\n`,
  );
}

function escapeMultipartValue(value: string): string {
  return value.replace(/["\r\n]/g, "_");
}
