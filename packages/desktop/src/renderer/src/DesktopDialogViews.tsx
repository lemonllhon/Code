import { useEffect, useRef, useState } from "react";
import type {
  DesktopAboutDialogState,
  DesktopDialogAction,
  DesktopEndpointPromptState,
} from "@lcode/shared";
import { LCodeAboutLogo } from "@lcode/ui/brand-logo";
import { Button, Input, Label } from "@lcode/ui/controls";

export function DesktopAboutDialogView({
  state,
  onAction,
}: {
  state: DesktopAboutDialogState;
  onAction: (action: DesktopDialogAction) => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter") {
        onAction({ type: "close" });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onAction]);

  return (
    <main
      aria-label={`${state.applicationName} About Window`}
      className="flex h-full w-full select-none items-center justify-center bg-surface text-foreground"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
        className="flex h-[280px] w-full max-w-[256px] flex-col px-4 pt-5 pb-3.5 [-webkit-app-region:drag]"
      >
        <div className="mx-auto min-h-0 w-full max-w-[222px] flex-1">
          <div
            aria-hidden="true"
            className="flex size-[52px] items-center justify-center rounded-xl border border-white/10 bg-gradient-to-b from-black to-neutral-900 shadow-md"
          >
            <LCodeAboutLogo className="size-8" />
          </div>
          <h1 id="about-title" className="mt-5 text-ui-base font-bold leading-snug text-foreground">
            {state.applicationName}
            <br />
            {state.versionLabel} {state.appVersion}
          </h1>
          <div className="mt-6 flex flex-col gap-3.5 text-ui-sm leading-snug text-foreground-subtle">
            {state.optimizationLine ? <div>{state.optimizationLine}</div> : null}
            <div>{state.copyright}</div>
          </div>
        </div>
        <Button
          type="button"
          autoFocus
          className="h-9 w-full rounded-full [-webkit-app-region:no-drag]"
          onClick={() => onAction({ type: "close" })}
        >
          {state.okButtonLabel}
        </Button>
      </section>
    </main>
  );
}

export function DesktopEndpointPromptView({
  state,
  onAction,
}: {
  state: DesktopEndpointPromptState;
  onAction: (action: DesktopDialogAction) => void;
}) {
  const [value, setValue] = useState(state.currentValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(state.currentValue);
  }, [state.currentValue]);

  useEffect(() => {
    const input = inputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onAction({ type: "cancel-endpoint" });
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onAction]);

  return (
    <main className="flex h-full w-full flex-col justify-between bg-background p-5 text-foreground">
      <form
        className="flex h-full flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          onAction({ type: "submit-endpoint", value });
        }}
      >
        <Label htmlFor="endpoint" className="mb-2 block text-ui-base font-semibold text-foreground">
          {state.label}
        </Label>
        <Input
          ref={inputRef}
          id="endpoint"
          value={value}
          placeholder={state.placeholder}
          spellCheck={false}
          onChange={(event) => setValue(event.target.value)}
        />
        <p className="mt-2 text-ui-sm text-foreground-subtle">{state.hint}</p>
        <div className="mt-auto flex justify-end gap-2 pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onAction({ type: "cancel-endpoint" })}
          >
            {state.cancelLabel}
          </Button>
          <Button type="submit">{state.saveLabel}</Button>
        </div>
      </form>
    </main>
  );
}
