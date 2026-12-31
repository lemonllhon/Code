import assert from "node:assert/strict";
import test from "node:test";
import { loadSource } from "./main-runtime-test-fixture.mjs";

test("Windows project executable IPC binds the sender, prompts by default and never uses a shell", async (t) => {
  const { registerWorkspaceExecutableIpc, testElectron: env } = await loadSource(
    t,
    "src/main/ipc/workspaceExecutableIpc.ts",
    {
      electron: `
        export const sender={mainFrame:{}}, win={id:7, webContents:sender};
        export const BrowserWindow={fromId:id=>id===7?win:null,fromWebContents:()=>win};
        export const calls=[], prompts=[], handlers=new Map(), settings={answer:0};
        export const ipcMain={handle:(name,handler)=>handlers.set(name,handler)};
        export const dialog={showMessageBox:async (owner,options)=>{
          prompts.push({owner,options});return {response:settings.answer};
        }};
      `,
      "@lcode/services/desktop-main":
        "export const getAppConfigDir=()=>'', readLocalWorktreeOrigin=async()=>null;",
      "node:fs/promises":
        "export const realpath=async path=>path, stat=async()=>({isFile:()=>true,dev:1n,ino:2n,size:3n,mtimeNs:4n,ctimeNs:5n});",
      "node:child_process": `
        import {calls} from 'electron';
        import {EventEmitter} from 'node:events';
        export function spawn(...args) {
          calls.push(args);
          const child=new EventEmitter();
          child.unref=()=>{};
          queueMicrotask(()=>child.emit('spawn'));
          return child;
        }
      `,
    },
    { define: { "process.platform": '"win32"' } },
  );
  const workspacePath = "C:\\project";
  const path = workspacePath + "\\bin\\build & run.exe";
  const request = { workspacePath, path };
  registerWorkspaceExecutableIpc({
    currentApplicationLocale: () => "zh-CN",
    windowWorkspaceMap: new Map([[env.win.id, new Set([workspacePath])]]),
  });
  const run = env.handlers.get("lcode:run-workspace-executable");
  const event = { sender: env.sender, senderFrame: env.sender.mainFrame };
  assert.equal(await run({ ...event, senderFrame: {} }, request), "failed");
  assert.equal(env.prompts.length, 0);
  assert.equal(await run(event, request), "canceled");
  assert.equal(env.calls.length, 0);
  const { owner, options } = env.prompts[0];
  assert.equal(owner, env.win);
  assert.equal(options.detail.split("\n")[0], path);
  assert.deepEqual(options.buttons, ["取消", "运行"]);
  assert.equal(options.defaultId, options.cancelId);
  assert.equal(options.cancelId, 0);
  env.settings.answer = 1;
  assert.equal(await run(event, request), "started");
  assert.equal(env.prompts.length, 2);
  assert.deepEqual(env.calls, [
    [path, [], { cwd: workspacePath + "\\bin", shell: false, stdio: "ignore", detached: true }],
  ]);
});
