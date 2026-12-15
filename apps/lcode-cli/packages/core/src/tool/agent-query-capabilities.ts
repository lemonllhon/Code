import { lspCapabilitiesSchema, type LspOperation } from "@lcode/shared";
import type { NativeInvoke } from "./project-routing-lsp.js";
export async function requireAgentQueries(
  invoke: NativeInvoke,
  operation: LspOperation,
  signal?: AbortSignal,
  query?: string,
) {
  const tailwind =
    query === "tailwind" && ["hover", "goToDefinition", "diagnostics"].includes(operation);
  if (
    !tailwind &&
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
      [
        {
          negotiate: true,
          ...(tailwind ? { acceptTailwind: true } : { acceptAgentQueries: true }),
        },
      ],
      signal,
    );
    const caps = lspCapabilitiesSchema.parse(value);
    if (tailwind ? caps.supportsTailwind : caps.supportsAgentQueries) return;
  } catch {
    signal?.throwIfAborted();
  }
  throw Object.assign(new Error("Target does not support agent queries."), {
    code: "unsupported_operation",
  });
}
