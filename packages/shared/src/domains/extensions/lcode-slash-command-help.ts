export { parseLCodeMemoryCommand, type LCodeMemoryCommand } from "./lcode-memory-command.js";

type BuiltinSlashSuggestion = {
  aliases?: readonly string[];
  summaryZh: string;
  name: string;
  summary: string;
  usage: string;
};

export type BuiltinLCodeSlashCommandHelpEntry = BuiltinSlashSuggestion & {
  details: readonly string[];
  detailsZh: readonly string[];
  presets?: readonly BuiltinSlashSuggestion[];
};

export const BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES: readonly BuiltinLCodeSlashCommandHelpEntry[] =
  [
    {
      details: [
        "Shows command-center help locally without creating a session or sending a model prompt.",
        "Pass a command name with or without the leading slash for command-specific help.",
      ],
      name: "help",
      summaryZh: "查看斜杠命令帮助。",
      detailsZh: ["在本地显示帮助。输入命令名称可查看具体用法，名称可带斜杠。"],
      summary: "Show this slash command help.",
      usage: "/help [command]",
    },
    {
      details: [
        "Opens a Coding Plan setup picker when called without arguments.",
        "Z.ai and BigModel browser login poll for authorization, then securely save credentials and refresh available models.",
        "Manual API key variants accept the API key as an argument.",
      ],
      name: "login",
      summaryZh: "配置 Coding Plan 服务商。",
      detailsZh: [
        "单独输入可打开服务商选择器。Z.ai 和 BigModel 支持浏览器登录，授权后保存凭据并刷新模型。手动配置时可将 API 密钥作为参数。",
      ],
      summary: "Set up a Coding Plan provider.",
      usage:
        "/login [zai-coding-plan|bigmodel-coding-plan|zai-coding-plan-api-key <api-key>|bigmodel-coding-plan-api-key <api-key>]",
    },
    {
      details: ["Deletes Z.ai OAuth credentials from the shared LCode credential store."],
      name: "logout",
      summaryZh: "退出 Coding Plan 并移除本地登录凭据。",
      detailsZh: ["从 LCode 共享凭据存储中删除 Z.ai 的 OAuth 登录凭据。"],
      summary: "Remove the shared Z.ai login credentials.",
      usage: "/logout",
    },
    {
      details: ["Runs the core manual compaction path and forwards optional summary instructions."],
      name: "compact",
      summaryZh: "压缩当前对话，可指定摘要要保留的内容。",
      detailsZh: ["手动压缩上下文时，会一并传入你提供的摘要要求。"],
      summary: "Compact the current conversation with optional instructions.",
      usage: "/compact [instructions]",
    },
    {
      details: [
        "Runs a normal agent turn that inspects the current workspace and creates or updates AGENTS.md.",
        "Existing AGENTS.md files should be edited rather than overwritten.",
        "This command targets the workspace root, not the user default ~/.lcode/AGENTS.md.",
      ],
      name: "init",
      summaryZh: "创建或更新工作区的 AGENTS.md。",
      detailsZh: [
        "检查当前工作区并在根目录创建说明文件。已有 AGENTS.md 时，仅编辑需要调整的内容。",
      ],
      summary: "Create or update workspace AGENTS.md instructions.",
      usage: "/init [notes]",
    },
    {
      details: [
        "Use /learn --review [scope] to review prompts, model bindings, project settings or rules without saving. For lessons from the current conversation, try /learn summarize lessons from this session.",
        "Check the evidence, duplicates and conflicts. Choose numbered suggestions to save, or specify an exact target and change. Each saved change is checked against its source.",
        "Use /learn --memory [topic] to review rules and Project Memory together. Confirm each change and check recall after saving.",
      ],
      name: "learn",
      presets: [
        {
          name: "learn --memory",
          usage: "/learn --memory [topic]",
          summary: "Review project rules and memory together, then confirm each change.",
          summaryZh: "联合审阅项目规则和记忆，逐项确认保存。",
        },
      ],
      summaryZh: "提炼会话经验，审阅项目配置和规则，可联合整理记忆。",
      detailsZh: [
        "用 /learn --review [范围] 只读审阅提示词、模型绑定、项目设置或规则。输入 /learn 总结这次会话的经验，可从用户指令和纠正中提炼建议。",
        "核对依据、重复项和冲突后，按编号选择要保存的建议。也可以直接指定目标和修改内容，保存后逐项复核。",
        "用 /learn --memory [主题] 联合审阅规则和项目记忆，逐项确认保存，更新索引并复核召回。例如 /learn --memory 发布流程。",
      ],
      summary:
        "Extract conversation lessons, review project settings and rules, then choose what to save.",
      usage: "/learn [scope or change | --review [scope] | --memory [topic]]",
    },
    {
      name: "memory",
      usage: "/memory [topic]",
      summary: "Organize and merge Project Memory files and update the MEMORY.md index.",
      summaryZh: "整理合并项目记忆文件并更新 MEMORY.md 索引。",
      details: [
        "List the storage location, project, members and memory files. Review the current session and available recall statistics.",
        "Find duplicates on the same topic, check the index and report verified changes with file paths. To focus on a topic, try /memory release process.",
        "Use /learn --memory [topic] to review rules at the same time.",
      ],
      detailsZh: [
        "列出存储位置、会话项目、成员和记忆文件，查看当前会话和可用的召回统计。",
        "检查同一主题下的重复内容，核对索引，列出已验证的变更和文件路径。可指定主题，例如 /memory 发布流程。",
        "如需同时检查规则，可用 /learn --memory [主题]。",
      ],
    },
    {
      details: [
        "Starts a durable expert workflow in yolo mode when called with a task.",
        "Use status, resume, or stop to manage the latest or a named workflow run.",
      ],
      name: "expert",
      summaryZh: "运行或管理专家工作流。",
      detailsZh: [
        "提供任务时以 yolo 模式启动可持续运行的专家工作流。用 status、resume 或 stop 管理最近一次或指定的运行。",
      ],
      summary: "Run or manage the expert workflow.",
      usage: "/expert [status|resume|stop|<task>]",
    },
    {
      aliases: ["variant"],
      details: [
        "In the TUI, type /effort or /variant to open composer suggestions.",
        "Submitting the empty command or list shows the current and selectable efforts as text.",
        "Use a listed level to switch the current session reasoning effort.",
      ],
      name: "effort",
      summaryZh: "查看或切换当前会话的推理档位。",
      detailsZh: [
        "在输入框键入 /effort 或 /variant 可查看建议。单独提交或使用 list 可列出当前和可选档位，提供档位名称即可切换。",
      ],
      summary: "Show or switch the current session reasoning effort.",
      usage: "/effort [list|<level>]",
    },
    {
      details: [
        "Lists this session's dynamic workflow runs with server-decided status and resumability.",
        "cancel without a run id cancels the only in-flight run, or lists candidates when there are several.",
        "resume asks the server; a run the server refuses reports the structured reason.",
      ],
      name: "dwf",
      summaryZh: "查看、取消或恢复动态工作流。",
      detailsZh: [
        "列表显示服务端报告的状态。cancel 未指定 ID 时会取消唯一正在运行的任务，存在多项时列出候选。resume 按运行 ID 恢复，失败时显示原因。",
      ],
      summary: "List, cancel, or resume dynamic workflow runs.",
      usage: "/dwf [list|cancel [runId]|resume <runId>]",
    },
    {
      details: [
        "In the TUI, opens a checkpoint picker when called without arguments.",
        "Use latest or a specific checkpoint id to bypass the picker.",
      ],
      name: "fork",
      summaryZh: "从工作区检查点创建新会话。",
      detailsZh: ["单独输入可打开检查点选择器，也可指定 latest 或检查点 ID。"],
      summary: "Fork a new session from a workspace checkpoint.",
      usage: "/fork [latest|checkpointId]",
    },
    {
      aliases: ["language"],
      details: [
        "Shows the current UI locale when called without arguments.",
        "Use auto, en-US, or zh-CN to switch and persist the UI locale.",
      ],
      name: "locale",
      summaryZh: "查看或切换界面语言。",
      detailsZh: ["单独输入可查看当前语言。使用 auto、en-US 或 zh-CN 切换并保存语言设置。"],
      summary: "Show or switch the UI locale.",
      usage: "/locale [auto|en-US|zh-CN]",
    },
    {
      details: [
        "Lists MCP server status by default.",
        "Use connect or disconnect with a configured server name to manage the session connection.",
      ],
      name: "mcp",
      summaryZh: "查看或管理已配置的 MCP 服务。",
      detailsZh: ["默认列出服务状态。使用 connect 或 disconnect 加服务名，可管理当前会话的连接。"],
      summary: "Show or manage configured MCP servers.",
      usage: "/mcp [list|status|connect <server>|disconnect <server>]",
    },
    {
      aliases: ["plugin"],
      details: [
        "Opens a TUI plugin panel when called without arguments.",
        "Rows show ✓ for enabled plugins and ○ for disabled plugins.",
        "Use enable or disable with a plugin id to persist the switch in user config.",
        "Plugin capability changes apply to new sessions.",
      ],
      name: "plugins",
      summaryZh: "打开插件管理器。",
      detailsZh: [
        "列表用 ✓ 和 ○ 标记启用和停用的插件。使用 enable 或 disable 加插件 ID 保存设置，新会话会使用更新后的插件能力。",
      ],
      summary: "Open the plugin manager.",
      usage: "/plugins [list|enable <plugin>|disable <plugin>]",
    },
    {
      details: [
        "Shows the current permission mode when submitted without arguments.",
        "Interactive TUI composer input opens a local picker before submit.",
        "Switchable modes are plan, build, edit, and yolo.",
        "Picker rows and explicit input submit /mode <mode> commands.",
      ],
      name: "mode",
      summaryZh: "查看或切换当前权限模式。",
      detailsZh: [
        "终端输入框支持选择模式。单独提交可查看当前模式，输入 plan、build、edit 或 yolo 可切换。",
      ],
      summary: "Show or switch the current permission mode.",
      usage: "/mode [plan|build|edit|yolo]",
    },
    {
      details: [
        "Shows the current and selectable models when called without arguments or with list.",
        "Use a provider/model id to select a model with its default reasoning effort; use /effort to change the effort.",
      ],
      name: "model",
      summaryZh: "查看或切换当前会话的模型。",
      detailsZh: [
        "单独输入或使用 list 查看模型。提供 provider/model 可按默认推理档位切换模型，随后可用 /effort 调整档位。",
      ],
      summary: "Show or switch the current session model.",
      usage: "/model [list|provider/model]",
    },
    {
      aliases: ["clear"],
      details: ["Starts a fresh root session and resets the TUI session projection."],
      name: "new",
      summaryZh: "在终端中新建会话。",
      detailsZh: ["创建新的根会话并重置终端会话视图。"],
      summary: "Start a fresh session in the TUI.",
      usage: "/new",
    },
    {
      aliases: ["continue"],
      details: [
        "In the TUI, opens a session picker when called without arguments.",
        "Resumes a specific session id when provided.",
        "/continue resumes the latest root session for the current directory.",
      ],
      name: "resume",
      summaryZh: "恢复已保存的会话。",
      detailsZh: ["单独输入可选择会话，也可提供会话 ID。/continue 会恢复当前目录最近的根会话。"],
      summary: "Resume a saved session.",
      usage: "/resume [sessionId]",
    },
    {
      details: [
        "In the TUI, opens a checkpoint picker when called without arguments.",
        "Use status to show the latest checkpoint, or latest/a checkpoint id to restore directly.",
      ],
      name: "rewind",
      summaryZh: "查看或恢复工作区检查点。",
      detailsZh: [
        "单独输入可选择检查点，status 显示最新检查点。使用 latest 或检查点 ID 可直接恢复。",
      ],
      summary: "Inspect or restore workspace checkpoints.",
      usage: "/rewind [latest|checkpointId]",
    },
    {
      details: [
        "Without a name, lists discoverable skills for the current working directory.",
        "With a name, rewrites the next prompt so the Skill tool must load that skill first.",
      ],
      name: "skill",
      summaryZh: "列出技能，或为下一次请求指定技能。",
      detailsZh: [
        "单独输入可列出当前工作目录的可用技能。提供技能名称后，Agent 会先加载该技能再处理任务。",
      ],
      summary: "List skills, or force the next prompt to load one.",
      usage: "/skill [<skill-name> [task]]",
    },
    {
      aliases: ["target"],
      details: [
        "Shows the current session goal when called without arguments.",
        "Setting a new objective overwrites an existing goal; replace is an explicit alias.",
        "Use pause, resume, or clear to manage the current goal.",
      ],
      name: "goal",
      summaryZh: "查看或设置当前会话目标。",
      detailsZh: [
        "单独输入可查看目标。输入新目标或使用 replace 可替换现有目标，pause、resume 和 clear 分别用于暂停、恢复和清除目标。",
      ],
      summary: "Show or set the current session goal.",
      usage: "/goal [pause|resume|clear|replace <objective>|<objective>]",
    },
    {
      details: [
        "Open Settings → Data & Statistics → Automatic Backup to check status, manage the schedule or back up now.",
      ],
      name: "backup",
      summaryZh: "打开 Git 自动备份设置指引。",
      detailsZh: ["在设置的「数据与统计 → 自动备份」中查看状态、管理计划或立即备份。"],
      summary: "Find Git automatic backup settings.",
      usage: "/backup [status|configure|enable|disable|run]",
    },
  ] as const;

// 菜单按候选名补全，单独写进 usage 只会出现在帮助里。带固定参数的候选仍由原命令解析。
export function builtinSlashCommandSuggestions(
  entry: BuiltinLCodeSlashCommandHelpEntry,
): readonly BuiltinSlashSuggestion[] {
  return [entry, ...(entry.presets ?? [])];
}

const builtinSuggestions = BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES.flatMap(
  builtinSlashCommandSuggestions,
);

export const PLAN_SLASH_COMMAND_DESCRIPTION = {
  "en-US": "Switch to Plan mode and optionally send a task.",
  "zh-CN": "切换到计划模式，可同时提交任务。",
} as const;

export function builtinSlashCommandDescription(
  name: string,
  locale: "en-US" | "zh-CN",
): string | undefined {
  if (name === "plan") return PLAN_SLASH_COMMAND_DESCRIPTION[locale];
  const entry = builtinSuggestions.find(
    (item) => item.name === name || item.aliases?.includes(name),
  );
  return locale === "zh-CN" ? entry?.summaryZh : entry?.summary;
}
