import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const ui = resolve(desktopRoot, "../ui");

test("composer and tool card share one scoped takeover, stale acks never affect another turn", async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: ui,
      loader: "jsx",
      contents: `
 import {createRoot} from "react-dom/client";
 import {CuaTakeoverProvider,CuaTakeoverControl,CuaResultLabel} from "@/features/cua-permission/CuaTakeover.js";
 const root=createRoot(document.getElementById("root"));
 window.calls=[];
 window.listeners=[];
 const subscribeTakeover=()=> (listener)=>{window.listeners.push(listener);return {dispose(){window.listeners=window.listeners.filter((l)=>l!==listener);}};};
 window.emitTakeover=(event)=>{for(const listener of [...window.listeners])listener(event);};
 const dispatch=(...args)=>{window.calls.push(args);return new Promise(resolve=>window.finish=resolve)};
 window.render=(turn,local=true,settled=!turn)=>root.render(<CuaTakeoverProvider enabled={local} workspaceKey="w" sessionId="s" settled={settled} turn={turn?{turnId:turn,toolCallId:"a"}:undefined} subscribeTakeover={subscribeTakeover} dispatch={dispatch}>
 <span data-finished={String(settled)}/><CuaTakeoverControl/><CuaTakeoverControl toolCallId="a"/><CuaTakeoverControl toolCallId="old"/>
 <CuaResultLabel text={JSON.stringify({type:"lcode_cua_outcome",status:"unconfirmed",dispatch:"possibly_sent",reason:"timeout",retryable:false})}/>
 </CuaTakeoverProvider>);
 window.render("first");`,
    },
    write: false,
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    tsconfig: resolve(ui, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
    plugins: [
      {
        name: "messages",
        setup(builder) {
          builder.onResolve({ filter: /^@\/shared\/i18n\/IntlProvider/ }, () => ({
            path: "intl",
            namespace: "ports",
          }));
          builder.onLoad({ filter: /.*/, namespace: "ports" }, () => ({
            contents:
              'import messages from "@/shared/i18n/locales/zh-CN.ts";export const useLCodeIntl=()=>({intl:{formatMessage:({id})=>messages[id]??id}})',
            resolveDir: ui,
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ executablePath: process.env.LCODE_TEST_BROWSER_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const buttons = page.getByRole("button", { name: "停止并接管" });
  await buttons.first().waitFor();
  assert.equal(await buttons.count(), 2);
  await page.getByText("操作结果未确认").waitFor();
  await page.evaluate(() => document.querySelectorAll("button").forEach((b) => b.click()));
  await page.getByText("正在停止…").first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ["takeOverComputerUse", { expectedTurnId: "first" }, "s"],
  ]);
  await page.evaluate(() => window.render("next"));
  await buttons.first().waitFor();
  await page.evaluate(() => window.finish({ status: "accepted" }));
  await buttons.last().click();
  await page.evaluate(() => window.render(null));
  await page.evaluate(() => window.finish({ status: "failed" }));
  await page.getByText("键鼠释放未确认").first().waitFor();
  await page.evaluate(() => window.render("third"));
  await buttons.first().press("Enter");
  await page.evaluate(() => window.finish({ status: "accepted" }));
  await page.getByText("本会话已释放键鼠").first().waitFor();
  await page.evaluate(() => window.render(null, true, false));
  await page.getByText("本会话已释放键鼠").first().waitFor({ state: "detached" });
  await page.evaluate(() => window.render(null));
  await page.locator('[data-finished="true"]').waitFor({ state: "attached" });
  assert.equal(await page.getByRole("status").filter({ hasText: "本会话已释放键鼠" }).count(), 0);
  await page.evaluate(() => window.render("fourth"));
  await buttons.first().click();
  await page.evaluate(() => window.render("fifth"));
  await buttons.first().waitFor();
  await page.evaluate(() => window.finish({ status: "accepted" }));
  await page.evaluate(() => window.render(null));
  await buttons.first().waitFor({ state: "detached" });
  assert.equal(await page.getByText("本会话已释放键鼠").count(), 0);
  await page.evaluate(() => window.render("third", false));
  await page.getByText("本会话已释放键鼠").first().waitFor({ state: "detached" });
  assert.equal(await buttons.count(), 0);

  // External takeover broadcast from desktop assistant synchronizes stopping -> released/unknown and ignores stale turns.
  await page.evaluate(() => window.render("sixth", true));
  await buttons.first().waitFor();
  await page.evaluate(() =>
    window.emitTakeover({
      schemaVersion: 1,
      workspaceKey: "w",
      sessionId: "s",
      turnId: "stale-turn",
      state: "released",
      source: "desktop-assistant",
      seq: 1,
      occurredAt: 1,
    }),
  );
  assert.equal(await buttons.count(), 2);
  await page.evaluate(() =>
    window.emitTakeover({
      schemaVersion: 1,
      workspaceKey: "w",
      sessionId: "s",
      turnId: "sixth",
      toolCallId: "a",
      state: "stopping",
      source: "desktop-assistant",
      seq: 2,
      occurredAt: 2,
    }),
  );
  await page.getByText("正在停止…").first().waitFor();
  await page.evaluate(() => window.render(null, true, true));
  await page.evaluate(() =>
    window.emitTakeover({
      schemaVersion: 1,
      workspaceKey: "w",
      sessionId: "s",
      turnId: "sixth",
      toolCallId: "a",
      state: "released",
      source: "desktop-assistant",
      seq: 3,
      occurredAt: 3,
    }),
  );
  await page.getByText("本会话已释放键鼠").first().waitFor();
});
