import { Plus, Trash2, X } from "lucide-react";
import type { LspServer } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export type ServerDraft = Omit<LspServer, "extensions"> & {
  key: string;
  mappings: [string, string][];
};

export function LspServerFields({
  server,
  update,
  remove,
}: {
  server: ServerDraft;
  update: (patch: Partial<ServerDraft>) => void;
  remove: () => void;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  const { args, mappings } = server;
  const field = (
    name: string,
    value: string,
    change: (text: string) => void,
    placeholder?: string,
  ) => (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-ui-sm text-foreground-subtle">
      {message(name)}
      <Input
        className="rounded-lg font-mono"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => change(event.target.value)}
        placeholder={placeholder}
      />
    </label>
  );
  const removeRow = (label: string, onClick: () => void, Icon = X) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={message(label)} onClick={onClick}>
          <Icon aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{message(label)}</TooltipContent>
    </Tooltip>
  );
  return (
    <div className="min-w-0 space-y-3 border-b border-border pb-3">
      <div className="flex items-end gap-2">
        {field("id", server.id, (id) => update({ id }), "my-lsp")}
        {removeRow("removeServer", remove, Trash2)}
      </div>
      {field("command", server.command, (command) => update({ command }))}
      <div className="space-y-1.5">
        {args.map((arg, i) => (
          <div className="flex items-end gap-2" key={i}>
            {field("argument", arg, (text) => update({ args: args.with(i, text) }), "--stdio")}
            {removeRow("removeArgument", () => update({ args: args.toSpliced(i, 1) }))}
          </div>
        ))}
        <Button
          variant="ghost"
          size="sm"
          disabled={args.length >= 64}
          onClick={() => update({ args: [...args, ""] })}
        >
          <Plus aria-hidden="true" />
          {message("addArgument")}
        </Button>
      </div>
      <div className="space-y-1.5">
        {mappings.map(([extension, language], i) => (
          <div className="flex items-end gap-2" key={i}>
            {field(
              "extension",
              extension,
              (text) => update({ mappings: mappings.with(i, [text, language]) }),
              ".ts",
            )}
            {field(
              "language",
              language,
              (text) => update({ mappings: mappings.with(i, [extension, text]) }),
              "typescript",
            )}
            {mappings.length > 1
              ? removeRow("removeMapping", () => update({ mappings: mappings.toSpliced(i, 1) }))
              : null}
          </div>
        ))}
        <Button
          variant="ghost"
          size="sm"
          disabled={mappings.length >= 256}
          onClick={() => update({ mappings: [...mappings, ["", ""]] })}
        >
          <Plus aria-hidden="true" />
          {message("addMapping")}
        </Button>
      </div>
    </div>
  );
}
