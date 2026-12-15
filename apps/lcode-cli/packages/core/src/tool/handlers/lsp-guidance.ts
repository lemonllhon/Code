import type { LspOperation, LspToolResult, LspDiagnostic } from "@lcode/shared";

const suggestions: Record<string, string> = {
  invalid_position: "Read the file again and check the 1-based UTF-16 position.",
  source_changed: "Read the updated file before querying again.",
  permission_denied: "Stop and check access to this workspace.",
  unavailable:
    "Check target LSP settings, exact trusted root, installed server and session availability. Use Outline, Grep or Read on the same project member.",
  timeout: "Narrow the request or use Grep and Read on this member. Avoid identical retries.",
  busy: "Use existing evidence or read relevant source while the server is busy.",
  unsupported_operation: "Use Outline or Grep on this member to find candidates.",
  server_error:
    "The language server failed on this symbol; check sibling results or fall back to Outline/Grep.",
};

export function failureGuidance(operation: LspOperation, code: string) {
  if (code === "cancelled") return "Query cancelled.";
  if (code === "unsupported_operation") {
    if (operation === "goToDeclaration")
      return "Query goToDefinition separately and label the result as a definition. Verify declarations in source.";
    if (operation === "workspaceDiagnostics")
      return "Pass files for a bounded scan, or query diagnostics per file.";
    if (operation === "signatureHelp")
      return "Use hover on the callee, then goToDefinition and Read overloads and actual arguments.";
    if (operation === "listMembers")
      return "Use goToTypeDefinition on the receiver. Check inherited members and visibility in source.";
    if (operation === "incomingCalls" || operation === "outgoingCalls")
      return "Use findReferences for candidate callers and Read the function body for outgoing calls.";
    if (operation === "supertypes" || operation === "subtypes")
      return "Use goToTypeDefinition and findReferences. Check explicit inheritance and structural matches.";
    if (operation === "goToImplementation")
      return "Find explicit implementers with findReferences and same-member Grep. Read structural candidates too.";
    if (operation === "previewRename" || operation === "codeActions")
      return "Read the source and assess a manual edit. Verify references and diagnostics.";
  }
  return suggestions[code] ?? "Check the target language server and the file position.";
}

function diagnosticAdvice(rows: LspDiagnostic[]) {
  const advice = new Set<string>();
  for (const row of rows) {
    const code = row.code ?? "";
    if (code === "E0599")
      advice.add(
        "Rust method diagnostics can be experimental. Verify the receiver, trait imports, enabled features, macros and generated code before editing.",
      );
    else if (row.source === "rust-analyzer")
      advice.add(
        "Native Rust diagnostics include experimental checks. Verify against source and authorized offline compiler checks.",
      );
    if (code === "BrokenImport")
      advice.add(
        "Verify go.work membership, go.mod replace directives, vendor and the offline module cache before changing method sets.",
      );
    if (/^(2307|2688)$/i.test(code)) advice.add("Check package exports and tsconfig paths.");
    if (/^CS0246$/i.test(code))
      advice.add("Check solution references, target framework and NuGet cache.");
    if (/^E043[23]$/i.test(code)) advice.add("Check Cargo workspace members and enabled features.");
    if (/^reportMissingImports$/i.test(code))
      advice.add("Check the Python interpreter and import roots.");
    if (/not on the classpath|cannot be resolved to a type/i.test(row.message))
      advice.add("Check Maven or Gradle module membership and classpath.");
    if (/could not import|no required module provides package/i.test(row.message))
      advice.add("Check go.work, go.mod and local replacements.");
    if (/file not found|include file/i.test(row.message) && /clang/i.test(row.source ?? ""))
      advice.add("Check compile_commands.json and include directories.");
    if (
      /^(2307|2688|CS0246|reportMissingImports|E0432|E0433)$/i.test(row.code ?? "") ||
      /cannot find (module|package)|no module named|unresolved import|could not import|not on the classpath|toolchain|sdk not found|找不到模块/i.test(
        row.message,
      )
    )
      advice.add("Check dependencies, paths and toolchain before changing logic.");
    else if (/syntax|parse error|unexpected token|语法/i.test(row.message))
      advice.add("Check syntax first and rescan for cascading errors.");
    else if (
      /assignable|type mismatch|mismatched types|incompatible type|类型不匹配/i.test(row.message)
    )
      advice.add("Check inferred types against declarations.");
    else advice.add("Inspect source before attributing the cause.");
  }
  return [...advice].join(" ");
}

export function judgmentGuidance(value: LspToolResult) {
  const hints = new Set<string>();
  const unavailable = new Set<LspOperation>();
  const empty = new Set<LspOperation>();
  const partial = new Set<LspOperation>();
  for (const item of [value, ...(value.additionalResults ?? [])]) {
    const op = item.operation;
    if ("error" in item) {
      if (item.error === "invalid_position")
        hints.add("Read the line and disambiguate the UTF-16 column.");
      unavailable.add(op);
      continue;
    }
    if (op === "codeActions" && item.preview?.text) {
      hints.add(
        "Keep original action numbers. Verify the diagnostic and receiver first. Prefer confirmed spelling or import fixes over creating methods. Commands are display-only. Suppressing a diagnostic does not fix its cause.",
      );
      if (
        /ignore|suppress|noqa|disable|忽略|禁用/i.test(item.preview.text) ||
        /^\+.*(?:@ts-|pyright:|noqa|eslint-disable|noinspection)/m.test(item.preview.patch ?? "")
      )
        hints.add(
          "Possible suppression: inspect the diff and resolve the underlying issue instead.",
        );
    }
    if (item.locations?.some(({ file_path }) => /\.[jt]sx$/i.test(file_path)))
      hints.add(
        "JSX does not identify React. Verify the package and runtime. For React, trace prop aliases, Hook consumers and Context providers; for Vue JSX check emits and slots.",
      );
    if (item.locations?.some(({ name }) => name === "dynamic.component"))
      hints.add(
        "Resolve dynamic component choices and registrations manually before renaming props.",
      );
    // 同批次的主查询可能仅返回 hover，组件证据常在附加符号或引用结果中。
    if (
      item.locations?.some((location) => /\.vue$/i.test(location.file_path)) ||
      item.preview?.files.some((file) => /\.vue$/i.test(file.file_path))
    ) {
      hints.add(
        "Check Vue script and template, parent props/emits, slots, v-model, kebab-case and dynamic registrations. Verify Nuxt auto-imports and aliases against config. Use impact then scan affected files in groups of up to 20.",
      );
      if (op === "documentSymbol") {
        const calls = item.locations?.filter(
          (location) => /\.vue$/i.test(location.file_path) && location.kind === "function",
        );
        if (calls?.some((call) => call.name?.startsWith("vue.")))
          hints.add(
            "Trace ref unwrapping in templates, computed inputs and watcher side effects before editing state.",
          );
        if (calls?.some((call) => call.name?.startsWith("pinia.")))
          hints.add(
            "Follow storeToRefs back to store state and getters. Check actions separately.",
          );
        if (calls?.some((call) => call.name?.startsWith("router.")))
          hints.add("Check named route registration, guard redirects and cancelled navigation.");
        hints.add(
          "Vue contract and binding labels are static candidates. Use source coordinates, not qualified labels, for lookup. Match v-model to its prop and update:<name> event. Check exposed methods via template refs and scoped slots at the parent. Verify imported types and spreads separately.",
        );
      }
    }
    if (
      (op === "goToDefinition" || op === "goToTypeDefinition") &&
      item.locations?.some(({ file_path }) =>
        /(?:^|[\\/])(?:\.nuxt|node_modules)[\\/]/i.test(file_path),
      )
    )
      hints.add(
        "Definitions include generated or dependency files. Trace imports and aliases to project source before editing.",
      );
    const reasons = item.reasons ?? [];
    if (op === "goToDeclaration" && item.status === "partial" && !item.locations?.length)
      hints.add(failureGuidance(op, "unsupported_operation"));
    if (reasons.includes("rust_workspace_incomplete"))
      hints.add(
        "Check Cargo metadata, rust-src and active features. Build scripts and procedural macros are disabled.",
      );
    if (
      item.locations?.some((loc) => loc.file_path.endsWith(".go")) &&
      (op === "goToImplementation" || op === "impact")
    )
      hints.add(
        "Check embedded interfaces, pointer versus value receivers and generic constraints across go.work modules.",
      );
    if (
      reasons.includes("workspace_incomplete") &&
      item.locations?.some((loc) => loc.file_path.endsWith(".java"))
    )
      hints.add(
        "Check the Maven reactor and cached JARs. Gradle source roots do not establish a complete classpath.",
      );
    if ((op === "impact" || op === "findReferences") && item.locations?.length) {
      const count = new Set(item.locations.map((location) => location.file_path)).size;
      const groups = Math.ceil(count / 20);
      hints.add(
        "Visible hits cover " +
          count +
          (count === 1 ? " distinct file" : " distinct files") +
          ". Include the source and verified consumers in workspaceDiagnostics before and after changes. Use at least " +
          groups +
          (groups === 1 ? " group" : " groups") +
          " of up to 20 files with the same anchor.",
      );
    }
    if (reasons.includes("unsupported")) unavailable.add(op);
    if (reasons.includes("scope_filtered"))
      hints.add("Some data was filtered. Stay within authorized scope.");
    if (reasons.includes("request_limit")) hints.add("Split the request into smaller file sets.");
    if (
      reasons.includes("workspace_incomplete") &&
      item.locations?.some((loc) => /\.(css|scss|less)$/i.test(loc.file_path))
    )
      hints.add(
        "Style references are bounded candidates. Check each package's imports, class prefixes and runtime values with Grep and Read. A missing match cannot rule out a consumer.",
      );
    else if (
      reasons.includes("rust_workspace_incomplete") ||
      reasons.includes("workspace_incomplete")
    )
      hints.add(
        "Incomplete analysis may reflect project loading or uncached external dependencies (Go, Cargo, Maven, NuGet). Downloads are managed in settings. Do not fetch dependencies or ask for download approval in chat. Verify with Grep and Read on the same member.",
      );
    if (item.status === "partial") partial.add(op);
    if (item.status === "empty" && !item.diagnostics && !item.workspace) empty.add(op);
    if (item.truncated && item.omitted && (item.locations || item.diagnostics || item.workspace))
      hints.add(
        "Pass offset (0-based) to paginate by rows received. If zero fit, narrow the query.",
      );
    if (item.diagnostics || item.workspace) {
      const rows = item.diagnostics ?? item.workspace!.items;
      hints.add(
        item.workspace
          ? "Only listed files are covered."
          : "Single file only. Verify project health separately.",
      );
      if (rows.length) hints.add(diagnosticAdvice(rows));
      else
        hints.add(
          "No diagnostics returned for this sample. Verify changed callers and run focused checks.",
        );
      if (item.workspace?.scope === "workspace" && item.status === "partial")
        hints.add(
          "Native coverage may disagree with file diagnostics. Recheck affected paths with explicit files before comparing.",
        );
      if (item.workspace?.comparison?.added)
        hints.add(
          "Inspect newly reported diagnostics first. Check changed contracts and callers before retrying.",
        );
      if (item.workspace?.scope === "impact")
        hints.add("Impact is a candidate set. Pass explicit files for a repeatable comparison.");
      if (item.workspace)
        hints.add(
          item.workspace.comparison
            ? "Delta covers reported identities only. Check remaining issues and run relevant tests."
            : "No verified delta. Do not claim resolution.",
        );
    }
    if (op === "findReferences" || op === "impact")
      hints.add(
        "Hits may include the declaration. Check actual callers, exports and dynamic registrations before removal.",
      );
    if (op === "goToImplementation")
      hints.add("Verify dispatch and structural or dynamic implementations in source.");
    if (op === "signatureHelp") hints.add("Check overloads against argument types.");
    if (op === "listMembers") {
      hints.add("Candidates only. Verify receiver type and accessibility.");
      if (item.status === "partial")
        hints.add(
          item.truncated
            ? "Output clipped. Narrow by prefix and check the declaration."
            : "Server candidates may be incomplete. Verify missing members at the type definition.",
        );
    }
    if (op === "workspaceSymbol")
      hints.add("Confirm symbol identity and range with documentSymbol or Read.");
    if (item.preview)
      hints.add(
        item.preview.patch && item.status === "ok"
          ? "Review all edits and verify diagnostics after applying."
          : "No applicable patch here. Inspect candidates or narrow the change.",
      );
    if (item.hover && item.truncated) hints.add("Read the declaration for full type information.");
    if (["incomingCalls", "outgoingCalls", "supertypes", "subtypes"].includes(op))
      hints.add("Direct relations only. Follow relevant edges.");
  }
  const messages: string[] = [];
  if (unavailable.size)
    messages.push(
      [...unavailable].join(",") +
        ": failed or unsupported. Try Outline, Grep and Read on the same member.",
    );
  if (unavailable.has("goToDeclaration") || empty.has("goToDeclaration"))
    messages.push(failureGuidance("goToDeclaration", "unsupported_operation"));
  if (partial.size) messages.push([...partial].join(",") + ": partial evidence only.");
  if (empty.size)
    messages.push([...empty].join(",") + ": no hits here. Check position, scope and Read source.");
  if (unavailable.size || partial.size || empty.size)
    messages.push("If evidence repeats, change query or source.");
  for (const hint of hints) {
    if (messages.join(" ").length + hint.length > 1750) break;
    messages.push(hint);
  }
  return messages.join(" ");
}
