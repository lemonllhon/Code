import { useMemo, useRef, useState } from "react";
import { StrictGoalDraft } from "@/features/conversation/timeline/goalCommandSubmission.js";
import { type GoalAcceptance, goalAcceptanceSchema } from "@lcode/shared";
import { Plus, ListChecks, Upload } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { goalAcceptanceZhCN } from "@/shared/i18n/locales/goalAcceptance.js";
import { MAX_GOAL_ACCEPTANCE_BYTES } from "@/features/conversation/timeline/slashCommands.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";

function parse(raw: string) {
  if (!raw || new TextEncoder().encode(raw).length > MAX_GOAL_ACCEPTANCE_BYTES) return null;
  try {
    const result = goalAcceptanceSchema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function GoalAcceptanceDialog({
  objective,
  submit,
}: {
  objective: string;
  submit: (value: GoalAcceptance, draft: StrictGoalDraft) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(() => new StrictGoalDraft());
  const { intl } = useLCodeIntl();
  const msg = (id: keyof typeof goalAcceptanceZhCN) => intl.formatMessage({ id });
  const [open, setOpen] = useState(false);
  const [json, setJson] = useState("");
  const [command, setCommand] = useState("");
  const [paths, setPaths] = useState("");
  const [error, setError] = useState<"chat.goal.check.fileError" | "chat.goal.check.error" | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const acceptance = useMemo(() => parse(json), [json]);
  const requirements = acceptance?.requirements ?? [];
  const inputs = paths
    .split(/\r?\n/u)
    .map((path) => path.trim())
    .filter(Boolean);
  const hasPending = !!(command.trim() || paths.trim());
  function edit(raw: string) {
    generation.current++;
    setLoading(false);
    setJson(raw);
    setError(null);
  }
  async function read(file: File) {
    const id = ++generation.current;
    setLoading(true);
    try {
      if (file.size > MAX_GOAL_ACCEPTANCE_BYTES) throw new Error();
      const raw = await file.text();
      if (id === generation.current) edit(raw);
    } catch {
      if (id === generation.current) {
        setLoading(false);
        setError("chat.goal.check.fileError");
      }
    }
  }
  function append() {
    let index = requirements.length + 1;
    while (requirements.some((check) => check.id === "check-" + index)) index++;
    edit(
      JSON.stringify(
        {
          policy: "strict",
          requirements: [
            ...requirements,
            {
              id: "check-" + index,
              description: command.trim(),
              source: "Bash",
              command: command.trim(),
              inputPaths: inputs,
              artifactPaths: [],
            },
          ],
        },
        null,
        2,
      ),
    );
    setCommand("");
    setPaths("");
  }
  async function confirm() {
    if (!acceptance || busy || loading || hasPending) return;
    setBusy(true);
    setError(null);
    try {
      if (await submit(acceptance, draft)) {
        setOpen(false);
        edit("");
        setDraft(new StrictGoalDraft());
      } else setError("chat.goal.check.error");
    } catch {
      setError("chat.goal.check.error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          generation.current++;
          setLoading(false);
          setOpen(next);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          className="mx-3 my-1 pointer-coarse:min-h-11"
          data-testid="goal-check-open"
        >
          <ListChecks />
          {msg("chat.goal.check.open")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="grid-cols-1 sm:max-w-xl"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onKeyDown={(event) => event.stopPropagation()}
        showCloseButton={!busy}
      >
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>{msg("chat.goal.check.title")}</DialogTitle>
          <DialogDescription className="break-words">
            {msg("chat.goal.check.help")}
          </DialogDescription>
        </DialogHeader>
        <p className="max-h-20 overflow-auto break-all font-medium">{objective}</p>
        <fieldset disabled={busy || draft.waiting} className="grid min-w-0 grid-cols-1 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{msg("chat.goal.check.json")}</span>
            <input
              ref={fileRef}
              className="hidden"
              aria-label={msg("chat.goal.check.file")}
              type="file"
              data-testid="goal-check-file"
              accept=".json,application/json"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void read(file);
              }}
            />
            <Button
              type="button"
              variant="outline"
              className="pointer-coarse:min-h-11"
              onClick={() => fileRef.current?.click()}
            >
              <Upload />
              {msg("chat.goal.check.file")}
            </Button>
          </div>
          <Textarea
            data-testid="goal-check-json"
            value={json}
            aria-label={msg("chat.goal.check.json")}
            placeholder={msg("chat.goal.check.hint")}
            className="h-24 resize-y font-mono"
            spellCheck={false}
            onChange={(event) => edit(event.target.value)}
            aria-invalid={!!json && !acceptance}
          />
          {!!json && !acceptance && (
            <p role="alert" className="text-destructive">
              {msg("chat.goal.check.invalid")}
            </p>
          )}
          <details
            className="min-w-0"
            onToggle={(event) => {
              if (hasPending) event.currentTarget.open = true;
            }}
          >
            <summary className="list-inside list-disclosure-closed cursor-pointer select-none font-medium pointer-coarse:py-3">
              {msg("chat.goal.check.manual")}
            </summary>
            <div className="mt-2 grid grid-cols-1 gap-2">
              <label>
                {msg("chat.goal.check.command")}
                <Input
                  data-testid="goal-check-command"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  maxLength={2000}
                  spellCheck={false}
                />
              </label>
              <label>
                {msg("chat.goal.check.paths")}
                <Textarea
                  data-testid="goal-check-paths"
                  value={paths}
                  onChange={(e) => setPaths(e.target.value)}
                  spellCheck={false}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                data-testid="goal-check-add"
                onClick={append}
                disabled={
                  loading ||
                  !command.trim() ||
                  !inputs.length ||
                  inputs.length > 64 ||
                  requirements.length >= 16 ||
                  (!!json && !acceptance)
                }
              >
                <Plus />
                {msg("chat.goal.check.add")}
              </Button>
            </div>
          </details>
        </fieldset>
        {requirements.map((item) => (
          <section
            key={item.id}
            className="grid grid-cols-1 gap-1 rounded-lg border bg-muted/40 p-3 break-all"
          >
            <span className="text-muted-foreground">
              {item.id} · {item.source}
            </span>
            <code dir="ltr" className="whitespace-pre-wrap font-medium">
              {item.command}
            </code>
            {item.args && <code dir="ltr">{JSON.stringify(item.args)}</code>}
            <p>
              {msg("chat.goal.check.inputs")} · {item.inputPaths.join(" · ")}
            </p>
            {item.artifactPaths.length > 0 && (
              <p>
                {msg("chat.goal.check.outputs")} · {item.artifactPaths.join(" · ")}
              </p>
            )}
          </section>
        ))}
        {error && (
          <p data-testid="goal-check-error" role="alert" className="text-destructive">
            {msg(draft.waiting ? "chat.goal.check.unknown" : error)}
          </p>
        )}
        <Button
          type="button"
          className="pointer-coarse:min-h-11 sm:justify-self-end"
          data-testid="goal-check-send"
          disabled={
            !acceptance || busy || loading || hasPending || error === "chat.goal.check.fileError"
          }
          onClick={() => void confirm()}
        >
          {msg(
            busy
              ? "chat.goal.check.pending"
              : draft.waiting
                ? "chat.goal.check.receipt"
                : "chat.goal.check.send",
          )}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
