import {
  TID_FEEDBACK_LOGS_OPT_IN,
  TID_FEEDBACK_MY_FEEDBACK_UNREAD_DOT,
  TID_FEEDBACK_OPEN_GITHUB,
} from "@lcode/shared";
import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { Textarea } from "@/components/ui/textarea.js";
import { cn } from "@/shared/lib/utils.js";
import { FeedbackNotificationDot } from "./FeedbackBadges.js";
import { useFeedbackStore } from "./feedbackStore.js";
import { SubmitProgressView } from "./FeedbackSubmitProgressView.js";
import { rememberFeedbackContactInput } from "./feedbackContactPreference.js";
import type { FeedbackSubmissionProgressState } from "./feedbackSubmissionJob.js";
import { ExternalLinkIcon, InboxIcon } from "lucide-react";

export function DescriptionSection({
  suggestion,
  value,
  max,
  onChange,
  formatMessage,
}: {
  suggestion: boolean;
  value: string;
  max: number;
  onChange: (value: string) => void;
  formatMessage: (id: string) => string;
}) {
  const privacyId = useId();
  const label = formatMessage(
    suggestion
      ? "feedback.submit.feature.descriptionLabel"
      : "feedback.submit.simple.descriptionTitle",
  );
  return (
    <Section title={label} right={<Counter value={value.length} max={max} />}>
      <Field>
        <Textarea
          autoFocus={!suggestion}
          aria-label={label}
          aria-describedby={suggestion ? privacyId : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={5}
          maxLength={max}
          placeholder={formatMessage(
            suggestion
              ? "feedback.submit.feature.descriptionPlaceholder"
              : "feedback.submit.simple.descriptionPlaceholder",
          )}
          // Textarea 默认的 field-sizing-content 会让无换行长文本撑大输入框宽度。
          // 反馈弹窗宽度固定，这里切到固定尺寸并允许长词换行，避免整窗横向溢出。
          className="field-sizing-fixed h-[136px] max-h-[136px] min-w-0 max-w-full resize-none overflow-y-auto rounded-xl border-input-border bg-input text-ui-base leading-6 whitespace-pre-wrap break-words text-foreground placeholder:text-foreground-subtlest hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused"
        />
      </Field>
      {suggestion && (
        <p id={privacyId} className="text-ui-sm leading-5 text-foreground-subtle">
          {formatMessage("feedback.suggestion.privacy")}
        </p>
      )}
    </Section>
  );
}

export function ContactSection({
  suggestion,
  value,
  max,
  onChange,
  formatMessage,
}: {
  suggestion: boolean;
  value: string;
  max: number;
  onChange: (value: string) => void;
  formatMessage: (id: string) => string;
}) {
  const label = formatMessage(
    suggestion ? "feedback.suggestion.contact" : "feedback.submit.simple.contactTitle",
  );
  return (
    <Section title={label}>
      <Field>
        <Input
          aria-label={label}
          type="text"
          inputMode="email"
          autoComplete="email"
          value={value}
          onChange={(event) => {
            // 联系方式是可选项，但用户一旦填过就希望下次自动带出。
            // 这里随输入实时持久化，不再依赖提交成功，避免网络失败或用户关闭弹窗导致记忆丢失。
            onChange(rememberFeedbackContactInput(event.target.value));
          }}
          maxLength={max}
          placeholder={formatMessage("feedback.submit.contact.placeholder")}
          className="h-10 rounded-xl border-input-border bg-input px-3 text-ui-base text-foreground placeholder:text-foreground-subtlest hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused"
        />
      </Field>
    </Section>
  );
}

export function LogUploadToggle({
  checked,
  onCheckedChange,
  label,
  hint,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 text-ui-base font-medium text-foreground">{label}</span>
        <Switch
          data-testid={TID_FEEDBACK_LOGS_OPT_IN}
          aria-label={label}
          size="sm"
          checked={checked}
          onCheckedChange={onCheckedChange}
          className="shrink-0"
        />
      </div>
      <span className="block text-ui-sm leading-5 text-foreground-subtle">{hint}</span>
    </div>
  );
}

export function SubmitFooter({
  suggestion,
  submitting,
  submitProgress,
  submitDisabled,
  onCancel,
  onViewTickets,
  onOpenGitHubIssues,
  onSubmit,
  formatMessage,
}: {
  suggestion: boolean;
  submitting: boolean;
  submitProgress: FeedbackSubmissionProgressState | null;
  submitDisabled: boolean;
  onCancel: () => void;
  onViewTickets: () => void;
  onOpenGitHubIssues: () => void;
  onSubmit: () => void;
  formatMessage: (id: string) => string;
}) {
  const unreadCount = useFeedbackStore((state) => state.unreadSummary.unreadCount);
  const hasUnread = unreadCount > 0;
  return (
    <div className="shrink-0 px-6 pb-6 pt-2">
      {submitting && submitProgress ? (
        <SubmitProgressView
          progress={submitProgress}
          processingLabel={formatMessage("feedback.submit.processing")}
        />
      ) : null}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2.5",
          submitting && submitProgress ? "mt-2.5" : "",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={onViewTickets}
            disabled={submitting}
            className={cn(
              "relative min-w-0 justify-start rounded-lg text-foreground-subtle hover:text-foreground",
              hasUnread && "border-emerald-500/45 text-foreground",
            )}
          >
            <InboxIcon className="size-4 shrink-0" />
            <span className="truncate">{formatMessage("feedback.center.ticketsTitle")}</span>
            {hasUnread ? (
              <>
                <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-emerald-500 px-1 text-ui-xs font-semibold leading-4 text-white">
                  {unreadCount}
                </span>
                <FeedbackNotificationDot
                  data-testid={TID_FEEDBACK_MY_FEEDBACK_UNREAD_DOT}
                  className="-bottom-1 left-1/2 -translate-x-1/2"
                  ringClassName="ring-popover"
                  size="md"
                />
              </>
            ) : null}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            data-testid={TID_FEEDBACK_OPEN_GITHUB}
            onClick={onOpenGitHubIssues}
            className="min-w-0 justify-start rounded-lg text-foreground-subtle hover:text-foreground"
          >
            <ExternalLinkIcon className="size-3.5 shrink-0" />
            <span className="truncate">{formatMessage("feedback.submit.openGitHubIssues")}</span>
          </Button>
        </div>
        <div className="ml-auto flex shrink-0 justify-end gap-2">
          <Button variant="ghost" size="lg" onClick={onCancel}>
            {formatMessage("common.cancel")}
          </Button>
          <Button
            size="lg"
            onClick={() => void onSubmit()}
            disabled={submitDisabled}
            className="rounded-lg"
          >
            {submitting ? (
              <>
                <span className="size-3.5 animate-spin rounded-full border border-current border-t-transparent" />
                {formatMessage("feedback.submit.submitting")}
              </>
            ) : (
              formatMessage(suggestion ? "feedback.suggestion.submit" : "feedback.submit.submit")
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Section({
  title,
  right,
  children,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-ui-base font-semibold text-foreground">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function Field({ right, children }: { right?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      {right ? <div className="flex items-center justify-end gap-2">{right}</div> : null}
      {children}
    </div>
  );
}

function Counter({ value, max }: { value: number; max: number }) {
  return (
    <span
      className={cn(
        "text-ui-xs tabular-nums",
        value > max ? "text-destructive" : "text-foreground-subtle",
      )}
    >
      {value}/{max}
    </span>
  );
}
