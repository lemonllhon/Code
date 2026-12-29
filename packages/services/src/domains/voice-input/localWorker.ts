import { Worker } from "node:worker_threads";
import { VoiceError, type VoiceOpenOptions, type VoiceRecognizer } from "./ports.js";

// 固定脚本随 Host 打包。路径经 workerData 传入，不把配置写进脚本。
// sherpa-onnx 2.0.4 的 WASM 接口是 acceptWaveform(sampleRate, samples)。
const WORKER = String.raw`
const {parentPort:port,workerData:dir}=require("node:worker_threads");
const {join}=require("node:path");
const file=name=>join(dir,name);
async function main(){
 const wasm=await require(file("sherpa-onnx-wasm-nodejs.js"))({});
 const {createOnlineRecognizer}=require(file("sherpa-onnx-asr.js"));
 const model=createOnlineRecognizer(wasm,{modelConfig:{
  transducer:{
    encoder:file("encoder.int8.onnx"),
    decoder:file("decoder.onnx"),
    joiner:file("joiner.int8.onnx")
  },
  tokens:file("tokens.txt"),numThreads:1,debug:0
 }});
 let stream, last="";
 port.on("message",pcm=>{
   if(pcm==="start"){
     stream=model.createStream();
     last="";
     port.postMessage({type:"ready"});
     return;
   }
   if(pcm===null){
     stream.acceptWaveform(16000,new Float32Array(8000));
     stream.inputFinished();
   }else{
     const samples=new Float32Array(pcm.length/2);
     const data=new DataView(pcm.buffer,pcm.byteOffset,pcm.byteLength);
     for(let i=0;i<samples.length;i++)samples[i]=data.getInt16(i*2,true)/32768;
     stream.acceptWaveform(16000,samples);
   }
   while(model.isReady(stream))model.decode(stream);
   const text=model.getResult(stream).text;
   if(pcm===null){
     stream.free();
     stream=null;
     last="";
     port.postMessage({type:"final",text});
   }else if(text!==last){
     last=text;
     port.postMessage({type:"interim",text});
   }
 });
}
main().catch(()=>process.exit(1));
`;

export function createWorkerPool() {
  const workers = new Set<Worker>();
  const retiring = new Set<Promise<number>>();
  let idle: { worker: Worker; timer: NodeJS.Timeout } | undefined;
  function discard(worker: Worker) {
    if (idle?.worker === worker) {
      clearTimeout(idle.timer);
      idle = undefined;
    }
    if (workers.delete(worker)) {
      const task = worker.terminate();
      retiring.add(task);
      void task.then(() => retiring.delete(task));
    }
  }
  function acquire(directory: string) {
    if (idle) {
      const { worker, timer } = idle;
      clearTimeout(timer);
      idle = undefined;
      return worker;
    }
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: directory,
      execArgv: [],
      stdout: true,
      stderr: true,
    });
    worker.stderr.resume();
    worker.stdout.resume();
    workers.add(worker);
    worker.on("error", () => discard(worker));
    worker.once("exit", () => discard(worker));
    return worker;
  }
  async function open(directory: string, options: VoiceOpenOptions): Promise<VoiceRecognizer> {
    const { signal, onInterim, onFailure } = options;
    signal.throwIfAborted();
    const worker = acquire(directory);
    let settled = false;
    let active = false;
    const ready = Promise.withResolvers<void>();
    let ending: ReturnType<typeof Promise.withResolvers<string>> | undefined;
    let timer = setTimeout(timeout, 30000);

    function release(keep: boolean) {
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", close);
      worker.off("exit", failed);
      worker.off("message", message);
      if (!keep || idle || !workers.has(worker)) discard(worker);
      else idle = { worker, timer: setTimeout(() => discard(worker), 60000).unref() };
    }
    function fail(error: VoiceError) {
      if (settled) return;
      release(false);
      if (!active) ready.reject(error);
      else if (ending) ending.reject(error);
      else if (error.code !== "aborted") onFailure(error);
    }
    function failed() {
      fail(new VoiceError("backend_unavailable", true));
    }
    function timeout() {
      fail(new VoiceError("timeout"));
    }
    function close() {
      fail(new VoiceError("aborted"));
    }
    function message(event: { type: string; text: string }) {
      if (settled) return;
      if (event.type === "ready") {
        clearTimeout(timer);
        active = true;
        ready.resolve();
      } else if (event.type === "interim") {
        onInterim(event.text);
      } else if (event.type === "final" && ending) {
        release(true);
        ending.resolve(event.text.trim());
      }
    }
    worker.on("exit", failed);
    worker.on("message", message);
    signal.addEventListener("abort", close, { once: true });
    worker.postMessage("start");
    await ready.promise;
    return {
      async push(bytes) {
        if (settled || ending) throw new VoiceError("aborted");
        // 仅复制本帧，避免 Node 的 Buffer 池连同其他帧一起进入工作线程。
        const frame = Uint8Array.from(bytes);
        worker.postMessage(frame, [frame.buffer]);
      },
      finish() {
        if (ending) return ending.promise;
        if (settled) return Promise.reject(new VoiceError("aborted"));
        ending = Promise.withResolvers<string>();
        timer = setTimeout(timeout, 30000);
        worker.postMessage(null);
        return ending.promise;
      },
      close,
    };
  }
  return {
    open,
    async dispose() {
      for (const worker of workers) discard(worker);
      await Promise.all(retiring);
    },
  };
}
