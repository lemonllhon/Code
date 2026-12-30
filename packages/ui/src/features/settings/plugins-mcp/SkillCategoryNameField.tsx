import { type ReactNode, useId, useRef, useState } from "react";
import {
  isSkillCategoryNameTaken,
  skillCategoryNameSchema,
  type SkillCategory,
  type SkillCategoryAction,
} from "@lcode/shared";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export interface SkillCategoryFormProps {
  custom: SkillCategory[];
  builtin: SkillCategory[];
  onClose: () => void;
  onSave: (action: SkillCategoryAction) => Promise<string | null>;
}

export function useSkillCategoryForm(onSave: SkillCategoryFormProps["onSave"]) {
  const { intl } = useLCodeIntl();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  // 两个表单都由工具栏条件挂载，Radix 没有 DialogTrigger 可还焦。
  // 打开时避免移动端直接弹出键盘，关闭时仅在没有新焦点（如 AI 草稿）时归还。
  const origin = useRef<HTMLElement | null>(null);
  const dialogProps = {
    showCloseButton: !busy,
    onOpenAutoFocus(event: Event) {
      const dialog = event.target;
      if (!(dialog instanceof HTMLElement)) return;
      const source = dialog.ownerDocument.activeElement;
      if (source instanceof HTMLElement && !dialog.contains(source)) origin.current = source;
      event.preventDefault();
      dialog.focus();
    },
    onCloseAutoFocus(event: Event) {
      const source = origin.current;
      if (!source?.isConnected || source.ownerDocument.activeElement !== source.ownerDocument.body)
        return;
      event.preventDefault();
      source.focus({ preventScroll: true });
    },
  };
  const t = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: "settings.skillForms." + key }, values);
  async function save(action: SkillCategoryAction) {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const reason = await onSave(action);
      setError(reason);
      return reason === null;
    } catch {
      setError(t("failure"));
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { intl, t, busy, error, clearError: () => setError(null), save, dialogProps };
}

export function categoryNameProblem(
  value = "",
  custom: readonly SkillCategory[],
  exceptId?: string,
) {
  if (!exceptId && custom.length >= 64) return "limit";
  if (!skillCategoryNameSchema.safeParse(value.trim()).success) return "invalid";
  if (isSkillCategoryNameTaken(value.trim(), custom, exceptId)) return "duplicate";
  return null;
}

export function SkillCategoryNameField({
  value,
  onChange,
  problem,
  testId,
  disabled,
  autoFocus,
  action,
}: {
  value: string | undefined;
  onChange: (value: string) => void;
  problem: ReturnType<typeof categoryNameProblem>;
  testId: string;
  disabled?: boolean;
  autoFocus?: boolean;
  action?: ReactNode;
}) {
  const id = useId();
  const { intl } = useLCodeIntl();
  const showProblem = problem && (problem === "limit" || (value !== undefined && !disabled));
  return (
    <div className="grid min-w-0 flex-1 grid-cols-1 gap-1.5">
      <label className="font-medium" htmlFor={id}>
        {intl.formatMessage({ id: "settings.skillForms.categoryName" })}
      </label>
      <div className="flex min-w-0 items-stretch gap-2">
        <Input
          size="lg"
          id={id}
          className="pointer-coarse:min-h-11"
          autoComplete="off"
          placeholder={intl.formatMessage({ id: "settings.skillForms.categoryHint" })}
          required
          value={value ?? ""}
          data-testid={testId}
          autoFocus={autoFocus}
          disabled={disabled || problem === "limit"}
          aria-invalid={!!showProblem}
          aria-describedby={showProblem ? id + "-error" : undefined}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
        {action}
      </div>
      {showProblem && (
        <span id={id + "-error"} className="text-ui-caption text-destructive" role="alert">
          {intl.formatMessage({ id: "settings.skillForms." + problem })}
        </span>
      )}
    </div>
  );
}
