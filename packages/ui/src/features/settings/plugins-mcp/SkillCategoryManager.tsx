import { useState } from "react";
import { ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import {
  categoryNameProblem,
  SkillCategoryNameField,
  type SkillCategoryFormProps,
  useSkillCategoryForm,
} from "./SkillCategoryNameField.js";

type Edit = { id: string; original: string } & (
  | { type: "rename"; name: string }
  | { type: "delete" }
);
type ReturnFocus = { id: string; type: "return"; action: Edit["type"] };

export function SkillCategoryManager({ custom, builtin, onClose, onSave }: SkillCategoryFormProps) {
  const { intl, t, busy, error, clearError, save, dialogProps } = useSkillCategoryForm(onSave);
  const [newName, setNewName] = useState<string>();
  const [draft, setDraft] = useState<Edit | ReturnFocus | null>(null);
  const edit =
    draft && draft.type !== "return" && custom.some((item) => item.id === draft.id) ? draft : null;
  // 后台刷新会带回更新后的 revision，必须保留开始编辑时看到的名称才能识别并发改名。
  const conflict =
    edit && custom.find((item) => item.id === edit.id && item.name !== edit.original);
  const restore = draft?.type === "return" ? draft : null;
  const problem = categoryNameProblem(newName, custom);
  const renameProblem =
    edit?.type === "rename" ? categoryNameProblem(edit.name, custom, edit.id) : null;
  const common = (key: string) => intl.formatMessage({ id: "common." + key });
  function select(next: Edit | null) {
    clearError();
    // 行内表单会卸载原按钮。取消或保存时让重建的按钮接回键盘焦点。
    setDraft(next ?? (edit && { type: "return", id: edit.id, action: edit.type }));
  }
  async function add() {
    if (!newName || problem || busy || edit) return;
    if (await save({ type: "create", name: newName.trim() })) setNewName(undefined);
  }
  async function apply() {
    if (!edit || busy || renameProblem || conflict) return;
    if (
      await save(
        edit.type === "rename"
          ? { type: "rename", id: edit.id, name: edit.name.trim() }
          : { type: "delete", id: edit.id },
      )
    )
      select(null);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="flex flex-col overflow-hidden sm:max-w-lg"
        {...dialogProps}
        onEscapeKeyDown={(event) => {
          if (edit) {
            event.preventDefault();
            if (!busy) select(null);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("manage")}</DialogTitle>
          <DialogDescription>{t("manageHint")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 py-1">
          <form
            className="min-w-0"
            onSubmit={(event) => {
              event.preventDefault();
              void add();
            }}
          >
            <SkillCategoryNameField
              value={newName}
              testId="skill-category-name"
              problem={problem}
              disabled={busy || !!edit}
              onChange={(value) => {
                setNewName(value);
                clearError();
              }}
              action={
                <Button
                  type="submit"
                  size="lg"
                  data-testid="skill-category-add"
                  disabled={busy || !!edit || !!problem}
                  className="pointer-coarse:min-h-11"
                >
                  {busy && !edit ? common("saving") : t("add")}
                </Button>
              }
            />
          </form>
          <section>
            <h3 className="mb-1 font-medium">
              {t("custom")} <span className="text-foreground-subtle">{custom.length}</span>
            </h3>
            {custom.length === 0 ? (
              <p className="text-foreground-subtle">{t("empty")}</p>
            ) : (
              <ul className="divide-y divide-border">
                {custom.map(({ id, name }) => (
                  <li key={id} className="py-1.5">
                    {edit?.id === id ? (
                      <form
                        className="space-y-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void apply();
                        }}
                      >
                        {conflict && !busy && (
                          <div className="flex flex-wrap items-center gap-2">
                            <p
                              role="alert"
                              className="min-w-0 flex-1 text-destructive [overflow-wrap:anywhere]"
                            >
                              {t("changed", { name })}
                            </p>
                            <Button
                              type="button"
                              variant="outline"
                              data-testid="skill-category-acknowledge"
                              onClick={() => select({ ...edit, original: name })}
                            >
                              {t("acknowledge")}
                            </Button>
                          </div>
                        )}
                        {edit.type === "rename" ? (
                          <SkillCategoryNameField
                            value={edit.name}
                            testId="skill-category-edit-name"
                            problem={renameProblem}
                            disabled={busy}
                            autoFocus
                            onChange={(value) => select({ ...edit, name: value })}
                          />
                        ) : (
                          <p className="[overflow-wrap:anywhere]" role="alert">
                            {t("confirm", { name })}
                          </p>
                        )}
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            autoFocus={edit.type === "delete"}
                            disabled={busy}
                            onClick={() => select(null)}
                            className="pointer-coarse:min-h-11"
                          >
                            {common("cancel")}
                          </Button>
                          <Button
                            type="submit"
                            variant={edit.type === "delete" ? "destructive" : "default"}
                            data-testid={
                              edit.type === "delete"
                                ? "skill-category-delete-confirm"
                                : "skill-category-edit-save"
                            }
                            disabled={
                              busy ||
                              !!conflict ||
                              !!renameProblem ||
                              (edit.type === "rename" && edit.name.trim() === name)
                            }
                            className="pointer-coarse:min-h-11"
                          >
                            {busy
                              ? common("saving")
                              : common(edit.type === "delete" ? "delete" : "save")}
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <div className="flex min-w-0 items-center gap-1">
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
                        <Button
                          size="icon"
                          type="button"
                          variant="ghost"
                          className="pointer-coarse:size-11"
                          data-testid={"skill-category-rename-" + id}
                          autoFocus={restore?.id === id && restore.action === "rename"}
                          aria-label={t("rename", { name })}
                          title={t("rename", { name })}
                          disabled={busy || !!edit}
                          onClick={() => select({ type: "rename", id, name, original: name })}
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button
                          size="icon"
                          type="button"
                          variant="ghost"
                          className="hover:text-destructive pointer-coarse:size-11"
                          data-testid={"skill-category-delete-" + id}
                          autoFocus={restore?.id === id && restore.action === "delete"}
                          aria-label={t("delete", { name })}
                          title={t("delete", { name })}
                          disabled={busy || !!edit}
                          onClick={() => select({ type: "delete", id, original: name })}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <details className="group text-foreground-subtle">
            <summary className="flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-md focus-visible:ring-2 focus-visible:ring-input-border-focused pointer-coarse:min-h-11">
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />
              {t("builtin")}
            </summary>
            <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {builtin.map((item) => (
                <li key={item.id}>{item.name}</li>
              ))}
            </ul>
          </details>
        </DialogBody>
        {error && (
          <p
            className="max-h-16 overflow-auto text-destructive [overflow-wrap:anywhere]"
            role="alert"
          >
            {error}
          </p>
        )}
        <DialogFooter className="flex-row flex-wrap justify-end">
          <Button
            type="button"
            variant="outline"
            className="pointer-coarse:min-h-11"
            disabled={busy}
            onClick={onClose}
          >
            {common("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
