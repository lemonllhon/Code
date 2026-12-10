import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { _electron } from "playwright-core";
import { startWorkflowProgressBrowser } from "../../web/test/workflow-execution-progress-browser.mjs";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

export async function startPetWindowFixture(t, options = {}) {
  const { port } = await startWorkflowProgressBrowser(t);
  const cache = join(desktopRoot, "node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(join(cache, "pet-market-"));
  let app;
  t.after(async () => {
    await app
      ?.evaluate(({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) win.destroy();
      })
      .catch(() => {});
    await app?.close().catch(() => {});
    await cleanupFixtureDirectory(directory);
  });
  const source = (file) => JSON.stringify(resolve(desktopRoot, file).replaceAll("\\", "/"));
  const aliases = {
    name: "workspace-entries",
    setup(builder) {
      builder.onResolve({ filter: /^@lcode\/(shared|model-option-map)$/ }, (args) => ({
        path: resolve(
          desktopRoot,
          args.path === "@lcode/shared"
            ? "../shared/src/index.ts"
            : "../model-option-map/src/index.ts",
        ),
      }));
    },
  };
  await build({
    stdin: { contents: `import ${source("src/preload/index.ts")};`, resolveDir: desktopRoot },
    outfile: join(directory, "preload.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    plugins: [aliases],
    logLevel: "silent",
  });
  await build({
    stdin: {
      resolveDir: desktopRoot,
      contents: `
 import {app,BrowserWindow,nativeImage} from 'electron';
 import {configureDesktopToolWindows} from ${source("src/main/windows/desktopToolWindows.ts")};
 import {requestQuickConversation} from ${source("src/main/windows/desktopQuickConversationWindows.ts")};
 import {registerPetMarketIpc} from ${source("src/main/pet-market/petMarketIpc.ts")};
 import {makePetZip} from ${source("src/main/pet-market/petPackageFixture.ts")};
 app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.disableHardwareAcceleration();
 app.whenReady().then(async()=>{
  const png=nativeImage.createFromBitmap(Buffer.from([80,150,120,255]),{width:1,height:1}).resize({width:1536,height:1872}).toPNG();
  const names=['mochi',...Array.from({length:11},(_,i)=>'demo-'+i),'bad'];
  const pet=id=>({id,displayName:id==='mochi'?'Mochi':id,ownerName:'Fixture',description:'Fixture companion',kind:'creature',spritesheetUrl:'https://codex-pets.net/assets/'+id+'.webp',downloadUrl:'/api/pets/'+id+'/download',spriteVersionNumber:1});
  const fetcher=async url=>{
   if(globalThis.offline)throw Error('fixture offline');
   const parsed=new URL(url),path=parsed.pathname;
   if(parsed.searchParams.has('sort'))return Response.json({error:'invalid sort'},{status:400});
   if(path==='/api/pets'){const page=Number(parsed.searchParams.get('page')??1),query=(parsed.searchParams.get('q')??'').toLowerCase();const rows=names.filter(id=>id.includes(query));return Response.json({pets:rows.slice((page-1)*12,page*12).map(pet),page,pageSize:12,total:rows.length});}
   if(path.endsWith('/download')){const id=path.split('/')[3];const manifest={id,displayName:'Mochi',description:'Fixture companion',spritesheetPath:'spritesheet.webp',spriteVersionNumber:id==='bad'?3:1};return new Response(await makePetZip([{name:'pet.json',bytes:Buffer.from(JSON.stringify(manifest))},{name:'spritesheet.webp',bytes:globalThis.spriteBytes??png}]),{headers:{'content-type':'application/zip'}});}
   if(path.startsWith('/api/pets/'))return Response.json({pet:pet(path.split('/')[3])});
   return new Response(globalThis.spriteBytes??png,{headers:{'content-type':globalThis.spriteMime??'image/png'}});
  };
  globalThis.petMarketEvents=[];
  const logger={info:(message,detail)=>globalThis.petMarketEvents.push({level:'info',message,detail}),warn:(message,detail)=>globalThis.petMarketEvents.push({level:'warn',message,detail})};
  registerPetMarketIpc({codexRoot:()=>${JSON.stringify(join(directory, "codex-pets"))},root:()=>${JSON.stringify(options.libraryRoot ?? join(directory, "pets"))},fetcher:${options.libraryRoot ? "undefined" : "fetcher"},logger});
  const owner=new BrowserWindow({show:true,width:1100,height:850,webPreferences:{preload:${JSON.stringify(join(directory, "preload.cjs"))},contextIsolation:true,nodeIntegration:false}});
  configureDesktopToolWindows(owner,()=>{});globalThis.owner=owner;globalThis.wake=requestQuickConversation;
  globalThis.configurePetOwner=window=>configureDesktopToolWindows(window,()=>{});globalThis.fixturePreload=${JSON.stringify(join(directory, "preload.cjs"))};
  await owner.loadURL('http://127.0.0.1:${port}/test/fixtures/conversation-send.html?quick&nativeQuick&petMarket&existing&theme=zai-dark${options.showPetSettings ? "&petDisplaySettings" : ""}');
 });app.on('window-all-closed',()=>app.quit());
 `,
    },
    outfile: join(directory, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    external: ["electron"],
    plugins: [aliases],
    logLevel: "silent",
  });
  await writeFile(
    join(directory, "bootstrap.cjs"),
    `const{app}=require('electron');process.on('uncaughtException',e=>{console.error(e);app.exit(1)});process.on('unhandledRejection',e=>{console.error(e);app.exit(1)});import(${JSON.stringify(pathToFileURL(join(directory, "main.mjs")).href)}).catch(e=>{console.error(e);app.exit(1)});`,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  app = await _electron.launch({
    executablePath: require("electron"),
    args: [join(directory, "bootstrap.cjs")],
    env,
  });
  const page = await app.firstWindow();
  const webp = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1536;
    canvas.height = 1872;
    const context = canvas.getContext("2d");
    context.fillStyle = "#509678";
    // 每个动作帧都有同一透明边距，原生命中回归不能依赖只有待机首帧有像素的假精灵。
    for (let row = 0; row < 9; row++)
      for (let frame = 0; frame < 8; frame++)
        context.fillRect(frame * 192 + 32, row * 208 + 32, 128, 144);
    return canvas.toDataURL("image/webp").split(",")[1];
  });
  await app.evaluate((_electron, base64) => {
    globalThis.spriteBytes = Buffer.from(base64, "base64");
    globalThis.spriteMime = "image/webp";
  }, webp);
  page.setDefaultTimeout(15000);
  return { app, page, directory };
}
