import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "SSH drafts belong to a connection flow and its destination",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const field = (id) => page.getByTestId(`ssh-${id}`);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const host = field("host-input");
    const password = field("password-input");
    const proxy = field("proxy-mode");
    const open = async (query) => {
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/remote-connection.html?${query}`);
      await field("connect-trigger").click();
      await host.waitFor();
    };
    await t.test(
      "changing a destination or a key drops stale secrets, including hidden ones",
      async () => {
        await open("device&prefill=direct");
        await host.fill(" saved.invalid ");
        assert.equal(await password.inputValue(), "fixture-password");
        for (const [input, value] of [
          [host, "changed.invalid"],
          [field("port-input"), "2223"],
          [field("username-input"), "other"],
        ]) {
          await input.fill(value);
          assert.equal(await password.inputValue(), "");
          await password.fill("temporary");
        }
        await field("auth-private-key").click();
        const key = field("private-key-input");
        const passphrase = page.locator("input[name=remote-ssh-private-key-passphrase]");
        await key.fill("/fixture/key");
        await passphrase.fill("temporary");
        await key.fill("/fixture/other");
        assert.equal(await passphrase.inputValue(), "");
        await passphrase.fill("temporary");
        await host.fill("new.invalid");
        assert.equal(await passphrase.inputValue(), "");
        await field("auth-password").click();
        assert.equal(await password.inputValue(), "");
      },
    );
    await t.test("a file picker from a closed draft cannot fill the new connection", async () => {
      await open("device");
      await field("auth-private-key").click();
      await page.getByTitle("Choose private key file").click();
      await button("Cancel").click();
      await field("dialog").waitFor({ state: "detached" });
      await field("connect-trigger").click();
      await field("auth-private-key").click();
      await page.evaluate(() => {
        window.remoteConnectionFixture.finishKeySelection("/fixture/old");
        return new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      });
      assert.equal(await field("private-key-input").inputValue(), "");
      await page.getByTitle("Choose private key file").click();
      await page.evaluate(() => window.remoteConnectionFixture.finishKeySelection("/fixture/new"));
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="ssh-private-key-input"]').value === "/fixture/new",
      );
    });
    await t.test("failed background attempt returns to the edited route", async () => {
      await open("device&prefill=direct&aliases=cloudflare");
      await proxy.click();
      await page.getByRole("option", { name: "Cloudflare Access" }).click();
      await button("Start connection").click();
      await button("Continue in background").click();
      await field("dialog").waitFor({ state: "detached" });
      await page.evaluate(() => window.remoteConnectionFixture.fail(0));
      await button("Back").click();
      await host.waitFor();
      assert.equal(await proxy.textContent(), "Cloudflare Access");
      assert.equal(await password.inputValue(), "fixture-password");
      await button("Start connection").click();
      assert.deepEqual(
        await page.evaluate(() =>
          window.remoteConnectionFixture.attempts.map(({ target }) => target.cloudflareAccess),
        ),
        [true, true],
      );
    });
    await t.test("cancel clears SSH and Docker drafts and the selected route", async () => {
      await open("aliases=cloudflare");
      await field("config-alias-select").click();
      await page.getByRole("option", { name: /tunnel/ }).click();
      await password.fill("temporary");
      await page.getByTestId("remote-kind-docker").click();
      const container = page.getByPlaceholder(/container name or ID/i);
      await container.fill("temporary-container");
      await button("Cancel").click();
      await field("dialog").waitFor({ state: "detached" });
      await field("connect-trigger").click();
      await field("dialog").waitFor();
      assert.equal(await page.getByTestId("remote-kind-ssh").getAttribute("aria-selected"), "true");
      assert.equal(await host.inputValue(), "");
      assert.equal(await password.inputValue(), "");
      assert.equal(await proxy.textContent(), "Direct (no proxy)");
      await page.getByTestId("remote-kind-docker").click();
      assert.equal(await container.inputValue(), "");
    });
    await t.test("a different ordinary alias has no stale unsupported proxy warning", async () => {
      await open("device&aliases=unsupported");
      const aliasSelect = field("config-alias-select");
      await aliasSelect.click();
      await page.getByRole("option", { name: /custom/ }).click();
      const warning = page.getByRole("alert").filter({ hasText: "ProxyCommand" });
      await warning.waitFor();
      await aliasSelect.click();
      await page.getByRole("option", { name: /ordinary/ }).click();
      assert.equal(await warning.count(), 0);
      assert.equal(await proxy.textContent(), "Direct (no proxy)");
    });
    for (const [alias, directive, method] of [
      ["tunnel", "ProxyJump", "Direct (no proxy)"],
      ["custom", "ProxyCommand", "Office HTTP"],
    ]) {
      await t.test(`${directive} needs an explicit route before connecting`, async () => {
        await open("device&prefill=cloudflare&aliases=unsupported");
        const start = button("Start connection");
        const aliasSelect = field("config-alias-select");
        await aliasSelect.click();
        assert.equal(await proxy.textContent(), "Cloudflare Access");
        assert.equal(await start.isDisabled(), false);
        await page.getByRole("option", { name: new RegExp(alias) }).click();
        assert.equal(await proxy.textContent(), "Choose a connection method");
        assert.equal(await start.isDisabled(), true);
        const warning = page.getByRole("alert").filter({ hasText: directive });
        await warning.waitFor();
        assert.equal(
          await proxy.getAttribute("aria-describedby"),
          await warning.getAttribute("id"),
        );
        await host.fill("changed.invalid");
        await password.fill("temporary");
        await password.press("Enter");
        assert.equal(await start.isDisabled(), true);
        assert.equal(await page.evaluate(() => window.remoteConnectionFixture.attempts.length), 0);
        await proxy.press("Space");
        await page.getByRole("option", { name: method }).click();
        assert.equal(await warning.count(), 0);
        await start.press("Enter");
        const target = await page.evaluate(() => window.remoteConnectionFixture.attempts[0].target);
        assert.equal("unsupportedProxy" in target, false);
        assert.equal("cloudflareAccess" in target, false);
        assert.equal(target.proxyProfileId, method === "Office HTTP" ? "fixture-http" : undefined);
      });
    }
    await t.test("invalid ports never reach the connection handler", async () => {
      await page.setViewportSize({ width: 320, height: 720 });
      await open("device&prefill=direct");
      await field("port-input").fill("65536");
      await password.fill("temporary");
      await button("Start connection").press("Enter");
      assert.equal(await page.evaluate(() => window.remoteConnectionFixture.attempts.length), 0);
      const warning = page.getByText("Enter a port from 1 to 65535.", { exact: true });
      const label = await warning.boundingBox();
      const cancel = await button("Cancel").boundingBox();
      assert.ok(label && cancel && label.y + label.height <= cancel.y);
      assert.equal(await page.getByRole("alert").textContent(), await warning.textContent());
    });
  },
);
