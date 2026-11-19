import { useRef, useState } from "react";
import { List, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

interface HeaderRow {
  id: number;
  name: string;
  value: string;
}

type HeaderIssue = "invalidName" | "duplicateName" | "invalidValue";
type EditorError = { rowId: number; issue: HeaderIssue } | { rowId?: never; issue: "saveFailed" };

function parseHeaderRows(
  rows: readonly HeaderRow[],
): { headers: Readonly<Record<string, string>> } | { rowId: number; issue: HeaderIssue } {
  const seen = new Set<string>();
  const entries: [string, string][] = [];
  for (const row of rows) {
    // 只容许 HTTP token 字符，防止换行或分隔符进入请求头名称。
    const name = row.name.trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name)) {
      return { rowId: row.id, issue: "invalidName" };
    }
    const normalizedName = name.toLowerCase();
    if (seen.has(normalizedName)) return { rowId: row.id, issue: "duplicateName" };
    if (/[^\t -~\x80-\xff]/u.test(row.value)) {
      return { rowId: row.id, issue: "invalidValue" };
    }
    seen.add(normalizedName);
    entries.push([name, row.value.replace(/^[ \t]+|[ \t]+$/gu, "")]);
  }
  return { headers: Object.fromEntries(entries) };
}

export function ProviderRequestHeadersSection({
  headers,
  onSave,
}: {
  headers: Readonly<Record<string, string>> | null | undefined;
  onSave: (headers: Readonly<Record<string, string>>) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<HeaderRow[]>();
  const [error, setError] = useState<EditorError>();
  const [saving, setSaving] = useState(false);
  const nextRowId = useRef(1);
  const rows =
    draft ??
    Object.entries(headers ?? {}).map(([name, value], index) => ({ id: -index, name, value }));
  const message = (id: string) =>
    intl.formatMessage({ id: `settings.modelProvider.requestHeaders.${id}` });

  function update(next: HeaderRow[]) {
    setDraft(next);
    setError(undefined);
  }

  function close() {
    setOpen(false);
    setDraft(undefined);
    setError(undefined);
  }

  async function save() {
    const result = parseHeaderRows(rows);
    if ("issue" in result) {
      setError(result);
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      await onSave(result.headers);
      close();
    } catch {
      // 模态遮罩会挡住详情反馈；保存失败要在弹框内可见并保留草稿。
      setError({ issue: "saveFailed" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="row-span-2 grid min-w-0 grid-rows-subgrid">
      <div className="text-ui-base text-foreground-subtle">{message("title")}</div>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (saving) return;
          if (next) setOpen(true);
          else close();
        }}
      >
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="w-full min-w-0 justify-start gap-2 text-left whitespace-normal"
          >
            <List className="size-4" aria-hidden="true" />
            {message("manage")}
          </Button>
        </DialogTrigger>
        <DialogContent
          aria-describedby={undefined}
          className="flex flex-col overflow-hidden sm:max-w-2xl"
        >
          <DialogHeader>
            <DialogTitle>{message("manage")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-2">
            {rows.map((row) => (
              <div
                key={row.id}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
              >
                <Input
                  aria-label={message("name")}
                  aria-invalid={error?.rowId === row.id && error.issue !== "invalidValue"}
                  placeholder="User-Agent"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                  value={row.name}
                  onChange={(event) =>
                    update(
                      rows.map((item) =>
                        item.id === row.id ? { ...item, name: event.target.value } : item,
                      ),
                    )
                  }
                />
                <Input
                  className="col-start-1 row-start-2 sm:col-start-2 sm:row-start-1"
                  aria-label={message("value")}
                  aria-invalid={error?.rowId === row.id && error.issue === "invalidValue"}
                  placeholder={message("value")}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                  value={row.value}
                  onChange={(event) =>
                    update(
                      rows.map((item) =>
                        item.id === row.id ? { ...item, value: event.target.value } : item,
                      ),
                    )
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="col-start-2 row-start-1 text-destructive sm:col-start-3"
                  aria-label={message("remove")}
                  disabled={saving}
                  onClick={() => update(rows.filter((item) => item.id !== row.id))}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ))}
            {error ? (
              <p role="alert" className="text-ui-caption text-destructive">
                {message(error.issue)}
              </p>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => update([...rows, { id: nextRowId.current++, name: "", value: "" }])}
            >
              <Plus className="size-4" aria-hidden="true" />
              {message("add")}
            </Button>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={saving}>
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
            </DialogClose>
            <Button type="button" disabled={saving || !draft} onClick={() => void save()}>
              {message("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
