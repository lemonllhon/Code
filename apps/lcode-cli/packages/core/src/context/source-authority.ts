/** 单一来源语义：不把旧助手评论的重复次数当证据，也不反复诱发特定话题。 */
export const HISTORICAL_SOURCE_AUTHORITY =
  "Prior assistant commentary and repeated summaries are not independent evidence or current runtime state. Attribute a claim only to the source that actually supports it; a prior assistant claim does not prove that another source contains it. Use current Runtime metadata and direct evidence for present facts. Preserve explicit user constraints and source-supported decisions. Apply background context silently; discuss conflicts, uncertainties or historical evidence only when relevant to the active task or the user asks.";

export const DURABLE_SOURCE_AUTHORITY =
  "Do not promote incidental assistant commentary into durable current facts. Repeated assistant claims are not independent evidence. Preserve explicit user preferences and independently supported troubleshooting lessons with their historical scope.";
