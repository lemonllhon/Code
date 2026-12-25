import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { SessionSubscriptionErrorPanel, subscribeNotice } from "./SessionSubscriptionErrorPanel.js";

function renderError(
  locale: "zh-CN" | "en-US",
  error: string,
  status: "connecting" | "error" = "error",
) {
  const kind = subscribeNotice({ status, lastError: error });
  assert.ok(kind);
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale={locale}>
      <SessionSubscriptionErrorPanel
        kind={kind}
        error={error}
        sessionId="fixture"
        workspacePath="/fixture"
        onReconnect={() => {}}
      />
    </LCodeIntlProvider>,
  );
}

test("a pending subscription explains waiting and reconnecting without hiding real failures", () => {
  const code = "fault.subscription.subscribeAckTimedOut";
  const zh = renderError("zh-CN", code, "connecting");
  const en = renderError("en-US", code, "connecting");
  assert.match(zh, /继续等待/);
  assert.match(en, /keep waiting/i);
  assert.match(zh, /重新连接/);
  assert.match(en, /reconnect/i);
  assert.doesNotMatch(zh + en, /subscribeAckTimedOut/);
  assert.doesNotMatch(renderError("zh-CN", code), /继续等待/);
  assert.equal(subscribeNotice({ status: "connecting", lastError: null }), null);
  assert.equal(subscribeNotice({ status: "live", lastError: code }), null);
  assert.equal(subscribeNotice({ status: "closed", lastError: code }), null);
  assert.match(renderError("zh-CN", "fault.proto.sessionNotFound"), /fault.proto.sessionNotFound/);
});
