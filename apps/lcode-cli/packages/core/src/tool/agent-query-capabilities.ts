import { lspCapabilitiesSchema, type LspOperation } from "@lcode/shared";
import type { NativeInvoke } from "./project-routing-lsp.js";
export async function requireAgentQueries(
  invoke: NativeInvoke,
  operation: LspOperation,
  signal?: AbortSignal,
) {
  if (
    ![
      "goToDeclaration",
      "signatureHelp",
      "listMembers",
      "previewRename",
      "codeActions",
      "workspaceDiagnostics",
    ].includes(operation)
  )
    return;
  try {
    const value = await invoke(
      "lsp",
      "capabilities",
      [{ negotiate: true, acceptAgentQueries: true }],
      signal,
    );
    if (lspCapabilitiesSchema.parse(value).supportsAgentQueries) return;
  } catch {
    signal?.throwIfAborted();
  }
  throw Object.assign(new Error("Target does not support agent queries."), {
    code: "unsupported_operation",
  });
}
