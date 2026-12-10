import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockWrapButton,
} from "@/features/conversation/markdown-elements/code-block.js";

export function ToolCodeDetails({
  code,
  language,
  label,
  copyLabel,
  testId,
}: {
  code: string;
  language: "text" | "json";
  label: string;
  copyLabel?: string;
  testId: string;
}) {
  return (
    <CodeBlock
      code={code}
      language={language}
      enableSyntaxHighlighting={language === "json"}
      renderMermaid={false}
      wrapLongLines
      className="min-w-0 border border-border/80"
      contentClassName="max-h-56"
      data-testid={testId}
    >
      <CodeBlockHeader>
        <span className="min-w-0 truncate text-ui-sm text-foreground-subtle">{label}</span>
        <CodeBlockActions>
          <CodeBlockWrapButton />
          <CodeBlockCopyButton title={copyLabel} />
        </CodeBlockActions>
      </CodeBlockHeader>
    </CodeBlock>
  );
}
