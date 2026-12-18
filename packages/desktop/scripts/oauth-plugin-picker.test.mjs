import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./main-runtime-test-fixture.mjs";

test("OAuth plugin picker stages only the native selection after explicit trust", async (t) => {
  const { registerOAuthPluginPicker, testElectron } = await loadSource(
    t,
    "src/main/ipc/oauthPluginPicker.ts",
    {
      electron: `export const handlers=new Map(),ipcMain={handle:(name,fn)=>handlers.set(name,fn)};
    export const state={selected:null,trust:false};
    export const dialog={showOpenDialog:async()=>({canceled:!state.selected,filePaths:[state.selected]}),
      showMessageBox:async options=>{state.message=options;return {response:Number(state.trust)}}};`,
      "@lcode/services/desktop-main": `export const getAppConfigDir=()=>"settings";
    export async function stageOAuthPlugin(source,root,confirm){
      const risk = source.includes("risk");
      return await confirm({name:'Test Plugin',version:'1.2.3',id:'demo',...(risk?{risk:true,riskNote:'Vendor may suspend accounts'}:{})})?source+'|'+root:null;
    }`,
    },
  );
  const { state, handlers } = testElectron;
  let locale = "zh-CN";
  registerOAuthPluginPicker(() => locale);
  const pick = handlers.get("lcode:select-oauth-plugin");
  assert.equal(await pick({}, "ignored"), null);
  assert.equal(state.message, undefined);
  state.selected = "chosen";
  assert.equal(await pick({}, "ignored"), null);
  assert.equal(state.message.defaultId, 0);
  assert.equal(state.message.cancelId, 0);
  assert.match(state.message.message, /Test Plugin 1\.2\.3/u);
  assert.match(state.message.detail, /chosen[\s\S]+本机权限/u);
  assert.equal(state.message.detail.includes("封禁风险"), false);
  state.selected = "chosen-risk";
  locale = "en-US";
  state.trust = true;
  assert.match(await pick({}, "ignored"), /^chosen-risk\|settings[\\/]oauth-plugins$/u);
  assert.match(
    state.message.detail,
    /trusted sources[\s\S]+Ban risk notice: Vendor may suspend accounts/u,
  );
});
