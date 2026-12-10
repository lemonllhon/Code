/*
 * Derived from vercel/ai-elements (packages/elements/src/tool.tsx).
 * Copyright 2023 Vercel, Inc. Licensed under Apache-2.0.
 * Modified by LCode: local integration, formatting and adaptations.
 * See THIRD-PARTY-NOTICES.md in the repository root for license and provenance.
 */
"use client";

import { cn } from "@/shared/lib/utils.js";
import type { DynamicToolUIPart, ToolUIPart } from "./ai-types.js";
import type { ComponentProps, ReactNode } from "react";
import { isValidElement } from "react";

import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockWrapButton,
} from "./code-block.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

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

export type ToolPart = ToolUIPart | DynamicToolUIPart;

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
