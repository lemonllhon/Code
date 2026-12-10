import type { ReactNode } from "react";
import {
  FilePenLineIcon,
  FileTextIcon,
  GitBranchIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react";

const ICON_CLASS = "size-4 shrink-0";

function readToolInputSummary(input: unknown, keys: readonly string[]): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export function resolveReadonlyToolPresentation(options: {
  family: string;
  toolName: string;
  input: unknown;
  statusLabel: string;
  formatMessage: (descriptor: { id: string }) => string;
}): { icon: ReactNode; kindLabel: string; primaryText: string } {
  const { family, toolName, input, statusLabel, formatMessage } = options;
  switch (family) {
    case "search":
      return {
        icon: <SearchIcon className={ICON_CLASS} aria-hidden="true" />,
        kindLabel: formatMessage({ id: "chat.toolCall.kind.search" }),
        primaryText: readToolInputSummary(input, ["query", "pattern", "prompt"]) ?? statusLabel,
      };
    case "shell":
      return {
        icon: <SquareTerminalIcon className={ICON_CLASS} aria-hidden="true" />,
        kindLabel: formatMessage({ id: "chat.toolCall.kind.terminal" }),
        primaryText: statusLabel,
      };
    case "file-read":
      return {
        icon: <FileTextIcon className={ICON_CLASS} aria-hidden="true" />,
        kindLabel: formatMessage({ id: "chat.toolCall.kind.read" }),
        primaryText: statusLabel,
      };
    case "file-write":
      return {
        icon: <FilePenLineIcon className={ICON_CLASS} aria-hidden="true" />,
        kindLabel: formatMessage({ id: "chat.toolCall.kind.edit" }),
        primaryText: statusLabel,
      };
    case "git":
      return {
        icon: <GitBranchIcon className={ICON_CLASS} aria-hidden="true" />,
        kindLabel: formatMessage({ id: "chat.toolCall.kind.git" }),
        primaryText:
          readToolInputSummary(input, ["action", "command", "subcommand"]) ?? statusLabel,
      };
    default:
      return {
        icon: <WrenchIcon className={ICON_CLASS} aria-hidden="true" />,
        kindLabel: toolName,
        primaryText: statusLabel,
      };
  }
}
