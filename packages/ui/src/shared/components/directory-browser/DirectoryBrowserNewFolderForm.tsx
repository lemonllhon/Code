import { useEffect, useRef } from "react";
import { FolderPlus, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function DirectoryBrowserNewFolderForm({
  value,
  submitting,
  error,
  onChange,
  onSubmit,
  onCancel,
}: {
  value: string;
  submitting: boolean;
  error: string;
  onChange: (nextValue: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { intl } = useLCodeIntl();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (error && !submitting) {
      inputRef.current?.focus();
    }
  }, [error, submitting]);

  return (
    <form
      data-directory-browser-new-folder=""
      data-testid="directory-browser-new-folder-form"
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (!submitting) onCancel();
      }}
    >
      <div className="flex flex-wrap items-stretch gap-2">
        <InputGroup className="min-h-9 min-w-0 flex-1 rounded-lg">
          <InputGroupAddon className="py-0 text-foreground-subtle">
            <FolderPlus className="size-4" />
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            data-testid="directory-browser-new-folder-input"
            type="text"
            size="lg"
            value={value}
            disabled={submitting}
            aria-label={intl.formatMessage({ id: "directoryBrowser.newFolderName" })}
            placeholder={intl.formatMessage({ id: "directoryBrowser.newFolderPlaceholder" })}
            className="min-h-9 min-w-0 max-sm:text-mobile-input-safe"
            onChange={(event) => onChange(event.target.value)}
          />
        </InputGroup>
        <div className="flex shrink-0 items-stretch gap-1">
          <Button
            type="submit"
            size="lg"
            className="min-h-9"
            disabled={submitting || !value.trim()}
            data-testid="directory-browser-new-folder-submit"
          >
            {submitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
            {intl.formatMessage({ id: "directoryBrowser.create" })}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="min-h-9"
            disabled={submitting}
            data-testid="directory-browser-new-folder-cancel"
            onClick={onCancel}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        </div>
      </div>
      {error ? (
        <p
          role="alert"
          data-testid="directory-browser-new-folder-error"
          className="text-ui-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
    </form>
  );
}
