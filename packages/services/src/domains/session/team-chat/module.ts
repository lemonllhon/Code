export const teamChatModule = {
  id: "team-chat",
  requires: ["shared", "rpc", "services"],
  provides: ["team-chat-service"],
  publicEntrypoints: ["contract.ts", "node.ts"],
} as const;
