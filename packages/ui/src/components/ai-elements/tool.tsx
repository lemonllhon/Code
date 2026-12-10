/*
 * Derived from vercel/ai-elements (packages/elements/src/tool.tsx).
 * Copyright 2023 Vercel, Inc. Licensed under Apache-2.0.
 * Modified by LCode: local integration, formatting and adaptations.
 * See THIRD-PARTY-NOTICES.md in the repository root for license and provenance.
 */
"use client";

import { Badge } from "../ui/badge.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.js";
import { cn } from "../lib/utils.js";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { isValidElement } from "react";

import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockWrapButton,
} from "./code-block.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

function looksLikeJsonText(value: string): boolean {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

export type ToolProps = ComponentProps<typeof Collapsible>;

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible
    className={cn("group not-prose mb-4 w-full rounded-md border", className)}
    {...props}
  />
);

export type ToolPart = ToolUIPart | DynamicToolUIPart;

export type ToolHeaderProps = {
  title?: string;
  className?: string;
} & (
  | { type: ToolUIPart["type"]; state: ToolUIPart["state"]; toolName?: never }
  | {
      type: DynamicToolUIPart["type"];
      state: DynamicToolUIPart["state"];
      toolName: string;
    }
);

const statusLabels: Record<ToolPart["state"], string> = {
  "approval-requested": "Awaiting Approval",
  "approval-responded": "Responded",
  "input-available": "Running",
  "input-streaming": "Pending",
  "output-available": "Completed",
  "output-denied": "Denied",
  "output-error": "Error",
};

const statusIcons: Record<ToolPart["state"], ReactNode> = {
  "approval-requested": <ClockIcon className="size-4 text-yellow-600" />,
  "approval-responded": <CheckCircleIcon className="size-4 text-blue-600" />,
  "input-available": <ClockIcon className="size-4 animate-pulse" />,
  "input-streaming": <CircleIcon className="size-4" />,
  "output-available": <CheckCircleIcon className="size-4 text-green-600" />,
  "output-denied": <XCircleIcon className="size-4 text-orange-600" />,
  "output-error": <XCircleIcon className="size-4 text-red-600" />,
};

export const getStatusBadge = (status: ToolPart["state"]) => (
  <Badge className="gap-1.5 rounded-full text-ui-base" variant="secondary">
    {statusIcons[status]}
    {statusLabels[status]}
  </Badge>
);

export const ToolHeader = ({
  className,
  title,
  type,
  state,
  toolName,
  ...props
}: ToolHeaderProps) => {
  const derivedName = type === "dynamic-tool" ? toolName : type.split("-").slice(1).join("-");

  return (
    <CollapsibleTrigger
      className={cn("flex w-full items-center justify-between gap-4 p-3", className)}
      {...props}
    >
      <div className="flex items-center gap-2">
        <WrenchIcon className="size-4 text-muted-foreground" />
        <span className="font-medium text-ui-base">{title ?? derivedName}</span>
        {getStatusBadge(state)}
      </div>
      <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
    </CollapsibleTrigger>
  );
};

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      "data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:slide-in-from-top-2 space-y-4 p-4 text-popover-foreground outline-none data-[state=closed]:animate-out data-[state=open]:animate-in",
      className,
    )}
    {...props}
  />
);

export type ToolInputProps = ComponentProps<"div"> & {
  input: ToolPart["input"];
};

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => {
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({ id: "chat.toolCall.mcp.parameters" });
  return (
    <div className={cn("overflow-hidden", className)} {...props}>
      <CodeBlock
        className="border border-border/80"
        code={JSON.stringify(input, null, 2)}
        language="json"
        renderMermaid={false}
        wrapLongLines
        contentClassName="max-h-56 overflow-auto [scrollbar-width:thin]"
      >
        <CodeBlockHeader className="px-3.5 pt-2.5 pb-1">
          <span className="min-w-0 truncate text-ui-xs font-medium text-chat-meta">{label}</span>
          <CodeBlockActions>
            <CodeBlockWrapButton />
            <CodeBlockCopyButton />
          </CodeBlockActions>
        </CodeBlockHeader>
      </CodeBlock>
    </div>
  );
};

export type ToolOutputProps = ComponentProps<"div"> & {
  output: ToolPart["output"];
  errorText: ToolPart["errorText"];
};

export const ToolOutput = ({ className, output, errorText, ...props }: ToolOutputProps) => {
  const { intl } = useLCodeIntl();
  if (!(output || errorText)) {
    return null;
  }

  if (errorText) {
    // 失败态只保留可读错误文本，避免将无效结构化结果与报错叠加重复渲染。
    return (
      <div
        className={cn(
          "max-h-60 overflow-auto rounded-xl border border-destructive/20 bg-destructive/[0.06] px-3.5 py-2.5 whitespace-pre-wrap break-words text-ui-sm text-destructive [scrollbar-width:thin]",
          className,
        )}
        {...props}
      >
        {errorText}
      </div>
    );
  }

  const resultLabel = intl.formatMessage({ id: "chat.toolCall.result" });
  const copyResultLabel = intl.formatMessage({ id: "chat.toolCall.mcp.copyResult" });

  if (typeof output === "object" && !isValidElement(output)) {
    return (
      <div className={cn("overflow-hidden", className)} {...props}>
        <CodeBlock
          className="border border-border/80"
          code={JSON.stringify(output, null, 2)}
          language="json"
          renderMermaid={false}
          wrapLongLines
          contentClassName="max-h-60 overflow-auto [scrollbar-width:thin]"
        >
          <CodeBlockHeader className="px-3.5 pt-2.5 pb-1">
            <span className="min-w-0 truncate text-ui-xs font-medium text-chat-meta">
              {resultLabel}
            </span>
            <CodeBlockActions>
              <CodeBlockWrapButton />
              <CodeBlockCopyButton title={copyResultLabel} />
            </CodeBlockActions>
          </CodeBlockHeader>
        </CodeBlock>
      </div>
    );
  }

  if (typeof output === "string") {
    const isJson = looksLikeJsonText(output);
    return (
      <div className={cn("overflow-hidden", className)} {...props}>
        <CodeBlock
          className="border border-border/80"
          code={output}
          language={isJson ? "json" : "text"}
          enableSyntaxHighlighting={isJson}
          renderMermaid={false}
          wrapLongLines
          contentClassName="max-h-60 overflow-auto [scrollbar-width:thin]"
        >
          <CodeBlockHeader className="px-3.5 pt-2.5 pb-1">
            <span className="min-w-0 truncate text-ui-xs font-medium text-chat-meta">
              {resultLabel}
            </span>
            <CodeBlockActions>
              <CodeBlockWrapButton />
              <CodeBlockCopyButton title={copyResultLabel} />
            </CodeBlockActions>
          </CodeBlockHeader>
        </CodeBlock>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "max-h-60 overflow-auto rounded-xl border border-border/80 bg-card px-3.5 py-2.5 text-ui-base text-foreground [scrollbar-width:thin] [&_table]:w-full",
        className,
      )}
      {...props}
    >
      {output as ReactNode}
    </div>
  );
};
