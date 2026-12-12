import { useState } from "react";
import { Plus, RotateCcw, Save, SlidersHorizontal } from "lucide-react";
import { lspServerListSchema, type LspServer, type LspServerConfig } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { LspServerFields, type ServerDraft } from "./LspServerFields.js";

function draft(server?: LspServer): ServerDraft {
  return {
    key: crypto.randomUUID(),
    id: server?.id ?? "",
    command: server?.command ?? "",
    args: server?.args ?? [],
    mappings: server ? Object.entries(server.extensions) : [["", ""]],
  };
}

export function LspServerEditor({
  pending,
  read,
  save,
}: {
  pending: boolean;
  read: () => Promise<LspServerConfig | undefined>;
  save: (config: LspServerConfig) => Promise<"conflict" | "invalidPath" | "saveFailed" | undefined>;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  const [editor, setEditor] = useState<{ revision: string; servers: ServerDraft[] | null }>();
  const [error, setError] = useState<string>();
  async function open() {
    const config = await read();
    if (config) {
      setError(undefined);
      setEditor({ revision: config.revision, servers: config.servers?.map(draft) ?? null });
    }
  }
  function change(servers: ServerDraft[] | null) {
    if (!editor) return;
    setError(undefined);
    setEditor({ ...editor, servers });
  }
  async function submit() {
    if (!editor || pending) return;
    const servers: LspServer[] = [];
    for (const { id, command, args, mappings } of editor.servers ?? []) {
      const extensions = Object.fromEntries(mappings);
      if (Object.keys(extensions).length !== mappings.length) return setError("validation");
      servers.push({ id, command, args, extensions });
    }
    const parsed = lspServerListSchema.safeParse(servers);
    if (!parsed.success) return setError("validation");
    const failure = await save({
      revision: editor.revision,
      servers: editor.servers ? parsed.data : null,
    });
    if (failure) setError(failure);
    else setEditor(undefined);
  }
  const servers = editor?.servers;
  return (
    <Dialog
      open={Boolean(editor)}
      onOpenChange={(next) => {
        if (pending) return;
        if (next) void open();
        else setEditor(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={pending}>
          <SlidersHorizontal aria-hidden="true" />
          {message("configure")}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex w-xl flex-col overflow-hidden" showCloseButton={!pending}>
        <DialogHeader className="pr-8">
          <DialogTitle>{message("configure")}</DialogTitle>
          <DialogDescription className="text-ui-sm">{message("customWarning")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <fieldset disabled={pending} className="min-w-0 space-y-3">
            {servers ? (
              servers.map((server, i) => (
                <LspServerFields
                  key={server.key}
                  server={server}
                  update={(patch) => change(servers.with(i, { ...server, ...patch }))}
                  remove={() => change(servers.toSpliced(i, 1))}
                />
              ))
            ) : (
              <p>{message("automatic")}</p>
            )}
            {servers?.length === 0 ? (
              <p className="text-ui-sm text-warning-foreground">{message("noServers")}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={(servers?.length ?? 0) >= 64}
                onClick={() => change([...(servers ?? []), draft()])}
              >
                <Plus aria-hidden="true" />
                {message("addServer")}
              </Button>
              {servers ? (
                <Button variant="ghost" onClick={() => change(null)}>
                  <RotateCcw aria-hidden="true" />
                  {message("restore")}
                </Button>
              ) : null}
            </div>
          </fieldset>
        </DialogBody>
        {error ? (
          <p role="alert" className="text-ui-sm text-destructive">
            {message(error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => setEditor(undefined)}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button disabled={pending} onClick={submit}>
            <Save aria-hidden="true" />
            {message("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
