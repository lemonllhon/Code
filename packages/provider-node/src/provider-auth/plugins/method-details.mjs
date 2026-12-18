const local = {
  "commandcode-plan": { index: 1, source: "Command Code CLI", fallback: true },
  cursor: { index: 1, source: "cursor-agent" },
  devin: { index: 1, source: "Devin CLI", fallback: true },
  grok: { index: 1, source: "Grok Build" },
  kiro: { index: 1, source: "Kiro CLI or IDE", writeback: true },
  workbuddy: { index: 1, source: "WorkBuddy desktop" },
  "workbuddy-ai": { index: 1, source: "WorkBuddy AI desktop" },
  bigmodel: { index: 2, source: "ZCode app's BigModel account", fallback: true },
  zai: { index: 2, source: "ZCode app's Z.AI account", fallback: true },
};
export function methodDetails(channel, index, method) {
  if (channel === "aws-quick")
    return {
      kind: index === 2 ? "local" : "browser",
      description:
        index === 2
          ? "Import the active Amazon Quick desktop sign-in on this Host. Browser OAuth needs no desktop app."
          : "Use Amazon Quick browser OAuth without the desktop app. Models are server routing modes; client tools use a text protocol, not ACP.",
    };
  if (channel === "antigravity-cli")
    return {
      kind: index === 0 ? "local" : "browser",
      description:
        "Uses Antigravity CLI (agy) on this Host for Google sign-in and ACP model offers. When connecting, LCode downloads the official CLI if missing. An existing user installation takes priority.",
    };
  if (channel === "dumate")
    return {
      kind: index === 0 ? "local" : index === 1 ? "browser" : "credentials",
      description:
        index === 0
          ? "Read-only import from DuMate desktop on this Host. Missing sign-in can use browser/Cookie instead; no CLI is required."
          : "Manually paste the full Cookie request header after signing in to Baidu. Required httpOnly cookies are absent from document.cookie. No desktop app or CLI is required.",
    };
  const has = (key) => method.prompts?.some((prompt) => prompt.key === key);
  if (channel === "grok" && has("path"))
    return {
      kind: "credentials",
      description:
        "Imports a CPA account file from this Host. Requires Grok Build CLI to maintain the sign-in. Stop using this account in CPA after import because its refresh token rotates.",
    };
  if (["qoder", "qoder-cn", "qoder-team"].includes(channel) && has("pat"))
    return {
      kind: "credentials",
      description: "Uses a personal access token (PAT) issued by Qoder, beginning with pt-.",
    };
  if (channel === "cursor" && index === 3)
    return {
      kind: "local",
      description:
        "Read-only import from the Cursor desktop app on this Host. Does not modify Cursor's database or consume its refresh token.",
    };
  const entry = local[channel];
  if (entry?.index === index)
    return {
      kind: "local",
      description: `Follows ${entry.source} on this Host. ${channel === "grok" ? "Requires Grok Build CLI. " : ""}${["bigmodel", "zai"].includes(channel) ? "Only the same account and team credentials are renewed; detect again after switching account, organization or project. " : ""}${entry.fallback ? "Keeps the imported snapshot if the source signs out." : "The source must remain signed in."}${entry.writeback ? " Refreshed credentials are written back to the source." : ""}`,
    };
  return {
    kind: method.type === "api" ? "credentials" : "browser",
    ...(channel === "grok"
      ? {
          description:
            "Requires Grok Build CLI on this Host. The CLI handles device-code sign-in and credential renewal.",
        }
      : typeof method.description === "string"
        ? { description: method.description }
        : {}),
  };
}

/** Kiro 的函数条件无法跨 Worker；目录与授权校验共用显式的可序列化规则。 */
export function methodPrompts(channel, method) {
  if (["qoder", "qoder-cn"].includes(channel))
    return [
      ...(method.prompts ?? []),
      {
        type: "select",
        key: "qoderPaidCredits",
        message: "When the free allowance is used up",
        default: "off",
        options: [
          { value: "off", label: "Stop" },
          { value: "on", label: "Allow this account to spend Qoder credits" },
        ],
      },
    ];
  return (method.prompts ?? []).map((prompt) =>
    channel === "kiro" && ["startUrl", "region"].includes(prompt.key)
      ? {
          ...prompt,
          condition: { key: "loginMethod", value: "enterprise" },
          ...(prompt.key === "region" ? { optional: true } : {}),
        }
      : prompt,
  );
}
export const factoryImportMethod = {
  id: "import-files",
  label: "Import Factory API key files",
  type: "api",
  kind: "import",
  description:
    "Import Factory keys from text, env or JSON files. Each key is verified with Factory; files are not followed after import.",
};

export function promptApplies(prompt, inputs) {
  if (prompt.when) {
    const value = inputs[prompt.when.key];
    if (value === undefined) return false;
    if (prompt.when.op === "eq" ? value !== prompt.when.value : value === prompt.when.value)
      return false;
  }
  if (typeof prompt.condition === "function") return Boolean(prompt.condition(inputs));
  if (prompt.condition) return inputs[prompt.condition.key] === prompt.condition.value;
  return true;
}
export function promptField(prompt) {
  const condition =
    typeof prompt.condition === "object"
      ? prompt.condition
      : prompt.when?.op === "eq"
        ? prompt.when
        : undefined;
  const value = prompt.defaultValue ?? prompt.default;
  return {
    key: prompt.key,
    label: prompt.message || prompt.key,
    type: ["select", "password"].includes(prompt.type) ? prompt.type : "text",
    ...(prompt.options
      ? {
          options: prompt.options.map(({ label, value, hint }) => ({
            label,
            value,
            ...(typeof hint === "string" ? { hint } : {}),
          })),
        }
      : {}),
    ...(prompt.optional === true ? { optional: true } : {}),
    ...(typeof prompt.placeholder === "string" ? { placeholder: prompt.placeholder } : {}),
    ...(typeof value === "string" ? { defaultValue: value } : {}),
    ...(condition ? { condition: { key: condition.key, value: condition.value } } : {}),
  };
}
