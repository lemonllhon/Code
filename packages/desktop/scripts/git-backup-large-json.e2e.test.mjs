import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const source = (path) => JSON.stringify(resolve(desktopRoot, "../services/src", path));

test(
  "startup Git backup handles a 201 MiB file with fast JSON enabled and deduplicates after restart",
  { timeout: 120_000 },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "git-backup-large-json-"));
    let app;
    let output = "";
    t.after(async () => {
      await app?.close();
      await cleanupFixtureDirectory(directory);
    });
    await build({
      stdin: {
        resolveDir: desktopRoot,
        loader: "ts",
        contents: `
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,open} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createGitBackupService} from ${source("git-backup/gitBackupService.ts")};
import {createBackupStore} from ${source("git-backup/gitBackupStore.ts")};
import {ensureKeyPair} from ${source("git-backup/gitBackupEncryption.ts")};
import {createBackupCrypto} from ${source("backup/node.ts")};
async function run() {
  const root=process.env.BACKUP_FIXTURE_ROOT!;
  const workspace=join(root,'workspace');
  const backupDir=join(root,'backup');
  await mkdir(join(workspace,'.git','objects','pack'),{recursive:true});
  const size=201*1024*1024;
  const file=await open(join(workspace,'.git','objects','pack','pack-fixture.pack'),'w');
  await file.truncate(size);await file.close();
  const values=new Map<string,string>();
  const credentials={load:async(key:string)=>values.get(key)??null,save:async(key:string,value:string)=>{values.set(key,value)},delete:async(key:string)=>{values.delete(key)}};
  const store=createBackupStore(backupDir,credentials);
  await store.configure({enabled:true,intervalMinutes:5,minio:{endpoint:'https://backup.example.test',accessKeyId:'fixture-id',accessKeySecret:'fixture-secret',bucket:'fixture-bucket',region:'us-east-1',pathPrefix:''},destinationEnabled:{minio:true}},{workspacePath:workspace},0);
  const objects=new Map<string,Buffer>();
  const writes:string[]=[];
  const fetch:typeof globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    const key=decodeURIComponent(url.pathname.slice('/fixture-bucket/'.length));
    if(init?.method==='PUT') {objects.set(key,init.body as Buffer);writes.push(key);return new Response(null,{status:200})}
    if(url.searchParams.has('prefix')) return new Response('<ListBucketResult><IsTruncated>false</IsTruncated>'+[...objects.keys()].map(key=>'<Contents><Key>'+encodeURIComponent(key)+'</Key></Contents>').join('')+'</ListBucketResult>',{status:200});
    const bytes=objects.get(key);
    return new Response(init?.method==='HEAD'?null:bytes,{status:bytes?200:404});
  };
  let now=1800000000000;
  const options={credentialService:credentials,fetch,now:()=>now,schedulerPollMs:3600000};
  async function cycle() {
    const service=createGitBackupService(backupDir,options);
    try {
      for(let i=0;i<4000;i++) {
        const state=await store.loadState();
        if(state.nextDueAt!==null&&state.nextDueAt>now&&!state.running) {assert.equal(state.error,null);return state}
        await sleep(10);
      }
      throw Error('automatic backup did not complete');
    } finally {service.dispose()}
  }
  const first=await cycle();
  assert.equal(first.lastBackupSize,size);
  assert.equal(writes.length,2);
  assert.match(writes[0]!,/archive.json$/);
  assert.match(writes[1]!,/manifest.json$/);
  const archive=objects.get(writes[0]!)!;
  // 此处使用现有 v2 读取逻辑验证大包；普通兼容性测试另有独立旧版解密器。
  const crypto=createBackupCrypto(backupDir,()=>ensureKeyPair(backupDir));
  const restored=await crypto.open(archive) as {data:{files:{content:string;sha256:string}[]}};
  const content=restored.data.files[0]!;
  const digest=createHash('sha256');
  for(let i=0;i<content.content.length;i+=4*65536)digest.update(Buffer.from(content.content.slice(i,i+4*65536),'base64'));
  assert.equal(digest.digest('hex'),content.sha256);
  now=first.nextDueAt!+1;
  await cycle();
  assert.equal(writes.length,2,'unchanged restart must reuse the existing checkpoint');
  (process as any).parentPort.postMessage({ok:true,rawBytes:size,archiveBytes:archive.length,uploads:writes.length,restored:true,restarted:true});
}
run().then(()=>process.exit(0),error=>{process.stderr.write(String(error.stack??error));process.exit(1)});
`,
      },
      outfile: join(directory, "child.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      logLevel: "silent",
    });
    await writeFile(
      join(directory, "main.cjs"),
      `
const {app,utilityProcess}=require('electron');
const {join}=require('node:path');
app.setPath('userData',join(__dirname,'profile'));
app.disableHardwareAcceleration();
app.whenReady().then(()=>{
 globalThis.backupProbe=()=>new Promise(resolve=>{
  const child=utilityProcess.fork(join(__dirname,'child.cjs'),[],{stdio:'pipe',execArgv:['--no-warnings','--js-flags=--json-stringify-fast-path'],env:{...process.env,BACKUP_FIXTURE_ROOT:__dirname},serviceName:'Isolated large Git backup regression'});
  let result,stderr='';
  child.stderr.on('data',chunk=>stderr=(stderr+chunk.toString()).slice(-8000));
  child.on('message',message=>result=message);
  child.on('exit',code=>resolve({code,result,stderr}));
 });
});
`,
    );
    app = await _electron.launch({
      executablePath: require("electron"),
      args: [join(directory, "main.cjs")],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, LCODE_ENV: "test" },
    });
    app.process().stderr.on("data", (chunk) => {
      output = (output + chunk).slice(-4000);
    });
    const result = await app.evaluate(() => globalThis.backupProbe());
    assert.equal(result.code, 0, result.stderr + output);
    assert.deepEqual(result.result, {
      ok: true,
      rawBytes: 201 * 1024 * 1024,
      archiveBytes: result.result.archiveBytes,
      uploads: 2,
      restored: true,
      restarted: true,
    });
    assert.ok(result.result.archiveBytes > 268435456);
  },
);
