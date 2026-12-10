import { useState } from "react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { SourceCheckoutChangedInfo } from "./sourceCheckoutError.js";

export interface SourceCheckoutRecoveryHandlers {
  onSwitchBack?: (branchName: string) => void | Promise<void>;
  onAdoptCurrent?: () => void | Promise<void>;
}

export function SourceCheckoutRecoveryActions({
  mismatch,
  recovery,
  buttonClassName,
}: {
  mismatch: SourceCheckoutChangedInfo;
  recovery?: SourceCheckoutRecoveryHandlers;
  buttonClassName?: string;
}) {
  const { intl } = useLCodeIntl();
  const [pending, setPending] = useState(false);
  if (!recovery) return null;

  const runAction = (action: () => void | Promise<void>) => {
    setPending(true);
    void Promise.resolve(action()).finally(() => setPending(false));
  };

  return (
    <>
      {mismatch.canSwitchBack && recovery.onSwitchBack ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          data-testid="chat-error-switch-back-branch"
          onClick={() => runAction(() => recovery.onSwitchBack!(mismatch.expected))}
          className={buttonClassName}
        >
          {intl.formatMessage(
            { id: "chat.error.sourceCheckoutSwitchBack" },
            { branch: mismatch.expected },
          )}
        </Button>
      ) : null}
      {recovery.onAdoptCurrent ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          data-testid="chat-error-adopt-source-checkout"
          onClick={() => runAction(() => recovery.onAdoptCurrent!())}
          className={buttonClassName}
        >
          {intl.formatMessage({ id: "chat.error.sourceCheckoutAdoptCurrent" })}
        </Button>
      ) : null}
    </>
  );
}
