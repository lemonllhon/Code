import { useId, useState } from "react";
import { Sparkles, Plus } from "lucide-react";
import {
  MAX_SKILL_MARKDOWN_BYTES,
  skillCategorySkillNameSchema,
  skillMarkdownBytes,
} from "@lcode/shared";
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
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  categoryNameProblem,
  SkillCategoryNameField,
  type SkillCategoryFormProps,
  useSkillCategoryForm,
} from "./SkillCategoryNameField.js";

interface SkillCreateDialogProps extends SkillCategoryFormProps {
  initialCategoryId: string | null;
  scope: "user" | "workspace";
  canCreate: boolean;
  onCreateWithAI?: () => void;
}

const AUTO = "__auto__";
const NEW = "__new__";

export function SkillCreateDialog({
  custom,
  builtin,
  initialCategoryId,
  scope,
  canCreate,
  onCreateWithAI,
  onSave,
  onClose,
}: SkillCreateDialogProps) {
  const { intl, t, busy, error, clearError, save, dialogProps } = useSkillCategoryForm(onSave);
  const id = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [category, setCategory] = useState(initialCategoryId ?? AUTO);
  const [newName, setNewName] = useState<string>();
  const creating = category === NEW;
  const choices = [...custom, ...builtin];
  const selected = choices.find((item) => item.id === category);
  const missing = !creating && category !== AUTO && !selected;
  const problem = creating ? categoryNameProblem(newName, custom) : null;
  const content = { name: name.trim(), description: description.trim(), body, mode };
  const validName = skillCategorySkillNameSchema.safeParse(content.name).success;
  const validDescription =
    !!content.description &&
    content.description.length <= 1024 &&
    !/[\p{Cc}\u2028\u2029]/u.test(content.description);
  const validInstructions = !!body.trim() && body.length <= 65536 && !body.includes("\0");
  const tooLarge =
    validInstructions &&
    content.name.length <= 64 &&
    content.description.length <= 1024 &&
    skillMarkdownBytes(content) > MAX_SKILL_MARKDOWN_BYTES;
  const validBody = validInstructions && !tooLarge;
  const valid = canCreate && validName && validDescription && validBody && !problem && !missing;

  async function submit() {
    if (!valid || busy) return;
    const success = await save({
      type: "createSkill",
      ...content,
      scope,
      categoryId: creating || category === AUTO ? null : category,
      ...(creating && newName ? { newCategoryName: newName.trim() } : {}),
    });
    if (success) onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="flex flex-col overflow-hidden sm:max-w-xl" {...dialogProps}>
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle>{intl.formatMessage({ id: "settings.skills.create.open" })}</DialogTitle>
            {onCreateWithAI && (
              <Button
                type="button"
                data-testid="skill-create-ai"
                variant="outline"
                disabled={busy}
                className="pointer-coarse:min-h-11"
                onClick={() => {
                  onClose();
                  onCreateWithAI();
                }}
              >
                <Sparkles aria-hidden="true" />
                {t("ai")}
              </Button>
            )}
          </div>
          <DialogDescription>
            {canCreate ? t(scope === "user" ? "personal" : "project") : t("readOnly")}
          </DialogDescription>
        </DialogHeader>
        {canCreate && (
          <>
            <DialogBody className="py-1">
              <form
                id={id}
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
                onChange={clearError}
              >
                <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-4">
                  <label className="grid min-w-0 gap-1.5">
                    <span className="font-medium">{t("name")}</span>
                    <Input
                      data-testid="skill-create-name"
                      required
                      aria-label={t("name")}
                      aria-describedby={id + "-name-hint"}
                      size="lg"
                      className="font-mono pointer-coarse:min-h-11"
                      spellCheck={false}
                      autoCapitalize="none"
                      autoComplete="off"
                      value={name}
                      placeholder={t("nameExample")}
                      aria-invalid={!!name && !validName}
                      onChange={(event) => setName(event.currentTarget.value)}
                    />
                    <span
                      id={id + "-name-hint"}
                      className={
                        name && !validName
                          ? "text-ui-caption text-destructive"
                          : "text-ui-caption text-foreground-subtle"
                      }
                    >
                      {t(name && !validName ? "nameInvalid" : "nameHint")}
                    </span>
                  </label>
                  <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="grid min-w-0 gap-1.5">
                      <label className="font-medium" htmlFor={id + "-category"}>
                        {t("category")}
                      </label>
                      <Select
                        value={missing ? "" : category}
                        disabled={busy}
                        onValueChange={(next) => {
                          if (next) setCategory(next);
                          clearError();
                        }}
                      >
                        <SelectTrigger
                          size="lg"
                          className="w-full min-w-0 pointer-coarse:min-h-11"
                          id={id + "-category"}
                          data-testid="skill-create-category"
                          aria-invalid={missing}
                        >
                          <SelectValue placeholder={t("category")}>
                            {selected && (
                              <span className="truncate" title={selected.name}>
                                {selected.name}
                              </span>
                            )}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          position="popper"
                          align="start"
                          className="w-(--radix-select-trigger-width)"
                        >
                          <SelectItem value={AUTO} className="pointer-coarse:min-h-11">
                            {t("auto")}
                          </SelectItem>
                          <SelectItem value={NEW} className="pointer-coarse:min-h-11">
                            <Plus aria-hidden="true" />
                            {t("new")}
                          </SelectItem>
                          {choices.map((item) => (
                            <SelectItem
                              key={item.id}
                              value={item.id}
                              className="pointer-coarse:min-h-11"
                            >
                              {item.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid min-w-0 gap-1.5">
                      <label className="font-medium" htmlFor={id + "-mode"}>
                        {t("mode")}
                      </label>
                      <Select
                        value={mode}
                        disabled={busy}
                        onValueChange={(next) => {
                          if (next === "auto" || next === "manual") setMode(next);
                          clearError();
                        }}
                      >
                        <SelectTrigger
                          size="lg"
                          id={id + "-mode"}
                          className="w-full min-w-0 pointer-coarse:min-h-11"
                          data-testid="skill-create-mode"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" align="start">
                          {(["auto", "manual"] as const).map((value) => (
                            <SelectItem
                              key={value}
                              value={value}
                              className="pointer-coarse:min-h-11"
                            >
                              {intl.formatMessage({ id: "settings.skills.mode." + value })}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {missing && (
                    <p className="text-destructive" role="alert">
                      {t("missing")}
                    </p>
                  )}
                  {creating && (
                    <SkillCategoryNameField
                      testId="skill-create-new-category"
                      value={newName}
                      onChange={setNewName}
                      problem={problem}
                    />
                  )}
                  <label className="grid min-w-0 gap-1.5">
                    <span className="font-medium">{t("description")}</span>
                    <Input
                      size="lg"
                      data-testid="skill-create-description"
                      required
                      className="pointer-coarse:min-h-11"
                      aria-label={t("description")}
                      aria-invalid={!!description && !validDescription}
                      value={description}
                      placeholder={t("descriptionHint")}
                      onChange={(event) => setDescription(event.currentTarget.value)}
                    />
                    {!!description && !validDescription && (
                      <span className="text-ui-caption text-destructive" role="alert">
                        {t("descriptionInvalid")}
                      </span>
                    )}
                  </label>
                  <label className="grid min-w-0 gap-1.5">
                    <span className="font-medium">{t("instructions")}</span>
                    <Textarea
                      data-testid="skill-create-body"
                      value={body}
                      required
                      aria-label={t("instructions")}
                      className="max-h-52 min-h-24 rounded-lg"
                      aria-invalid={!!body && !validBody}
                      aria-describedby={
                        !!body && !validBody ? id + "-instructions-error" : undefined
                      }
                      placeholder={t("instructionsHint")}
                      onChange={(event) => setBody(event.currentTarget.value)}
                    />
                    {!!body && !validBody && (
                      <span
                        id={id + "-instructions-error"}
                        className="text-ui-caption text-destructive"
                        role="alert"
                      >
                        {t(tooLarge ? "tooLarge" : "instructionsInvalid")}
                      </span>
                    )}
                  </label>
                </fieldset>
              </form>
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
                variant="ghost"
                type="button"
                className="pointer-coarse:min-h-11"
                disabled={busy}
                onClick={onClose}
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="submit"
                form={id}
                data-testid="skill-create-submit"
                className="pointer-coarse:min-h-11"
                disabled={busy || !valid}
              >
                {busy ? intl.formatMessage({ id: "common.saving" }) : t("create")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
