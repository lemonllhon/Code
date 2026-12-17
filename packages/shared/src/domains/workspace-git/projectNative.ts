import { z } from "zod";
import {
  lspBatchQuerySchema,
  lspCapabilitiesRequestSchema,
  lspQuerySchema,
  lspScanLeaseRequestSchema,
} from "./lsp.js";
export * from "./lsp.js";

export const PROJECT_NATIVE_METHOD = "project/native";
export const PROJECT_NATIVE_ROUTE_METHOD = "project/routeNative";
// 部署能力契约：方法存在不代表请求能越过等待 admission 的会话命令。
export const PROJECT_NATIVE_INDEPENDENT_SCHEDULING_MARKER =
  "lcode_protocol.project_native.independent";
export const projectNativeOperationSchema = z
  .strictObject({
    port: z.enum(["filesystem", "execution", "gitAccount", "gitContext", "lsp"]),
    method: z.enum([
      "capabilities",
      "query",
      "queryBatch",
      "verifyScanLease",
      "releaseScanLease",
      "createDirectory",
      "stat",
      "realpath",
      "readTextFile",
      "readBinaryFile",
      "readTextFileRange",
      "inspectInstructions",
      "writeTextFile",
      "removeFile",
      "listDirectory",
      "searchFiles",
      "searchText",
      "run",
      "runBashWithBackgroundLifecycle",
      "runBatch",
      "supportsConfirmedBatch",
      "extractOutline",
      "searchSymbols",
      "vfsGlob",
      "vfsGrep",
      "getDaemonStats",
      "invalidatePaths",
      "start",
      "getBackgroundTask",
      "waitForBackgroundTask",
      "readBackgroundBashOutput",
      "cancelBackgroundTask",
      "close",
      "cancelCall",
      "resolve",
    ]),
    args: z.array(z.json()).max(3),
  })
  .refine(({ port, method, args }) => {
    const lspOnlyMethods = new Set([
      "query",
      "queryBatch",
      "capabilities",
      "verifyScanLease",
      "releaseScanLease",
    ]);
    if (port !== "lsp") return !lspOnlyMethods.has(method);
    if (method === "capabilities")
      return (
        args.length === 0 ||
        (args.length === 1 && lspCapabilitiesRequestSchema.safeParse(args[0]).success)
      );
    if (method === "query") return args.length === 1 && lspQuerySchema.safeParse(args[0]).success;
    if (method === "verifyScanLease" || method === "releaseScanLease")
      return args.length === 1 && lspScanLeaseRequestSchema.safeParse(args[0]).success;
    return (
      method === "queryBatch" && args.length === 1 && lspBatchQuerySchema.safeParse(args[0]).success
    );
  }, "Invalid project native LSP operation");
export const projectNativeRequestSchema = z.strictObject({
  ownerId: z.string().min(1).max(200),
  callId: z.string().min(1).max(200),
  routeToken: z.string().min(1).max(65536),
  operation: projectNativeOperationSchema,
});
export const projectNativeResultSchema = z.json();
export type ProjectNativeOperation = z.infer<typeof projectNativeOperationSchema>;
export type ProjectNativeRequest = z.infer<typeof projectNativeRequestSchema>;
export type ProjectNativeResult = z.infer<typeof projectNativeResultSchema>;

/** JSON RPC 保留原生端口的 Date、二进制和 undefined；不能把文件内容或退出码当作展示文本转发。 */
export function encodeProjectNativeValue(value: unknown): ProjectNativeResult {
  if (value === undefined) return { $native: "undefined" };
  if (value instanceof Date) return { $native: "date", value: value.toISOString() };
  if (value instanceof Uint8Array) {
    let binary = "";
    for (let offset = 0; offset < value.length; offset += 8192)
      binary += String.fromCharCode(...value.subarray(offset, offset + 8192));
    return { $native: "bytes", value: btoa(binary) };
  }
  if (Array.isArray(value)) return value.map(encodeProjectNativeValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, encodeProjectNativeValue(child)]),
    );
  return projectNativeResultSchema.parse(value);
}
export function decodeProjectNativeValue(value: ProjectNativeResult): unknown {
  if (Array.isArray(value)) return value.map(decodeProjectNativeValue);
  if (value && typeof value === "object") {
    if (value.$native === "undefined") return undefined;
    if (value.$native === "date" && typeof value.value === "string") return new Date(value.value);
    if (value.$native === "bytes" && typeof value.value === "string")
      return Uint8Array.from(atob(value.value), (character) => character.charCodeAt(0));
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, decodeProjectNativeValue(child)]),
    );
  }
  return value;
}
