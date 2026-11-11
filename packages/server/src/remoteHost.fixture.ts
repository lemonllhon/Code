import { spawn } from "node:child_process";
import { ServiceCollection } from "@lcode/services";
import { startRemoteHost } from "./remoteHost.js";
import { acceptRemoteHostAttachment } from "./remoteHostAttachment.js";
import { attachRemoteHost, bridgeRemoteHost, launchRemoteHost } from "./remoteHostBridge.js";
import { createStdioServer, wrapStdio } from "./stdio.js";
import type { RemoteHostEndpoint } from "./remoteHostEndpoint.js";

const endpoint = JSON.parse(process.env.LCODE_TEST_ENDPOINT!) as RemoteHostEndpoint;
if (process.argv.includes("--remote-host-daemon")) {
  let child: ReturnType<typeof spawn> | undefined;
  let executions = 0;
  let progress = 0;
  let completed = false;
  const owner = await startRemoteHost({
    endpoint,
    onError: (error) => console.error(error),
    createRuntime: async () => {
      const services = new ServiceCollection().register(
        { channelName: "fixture" },
        {
          start() {
            if (!child) {
              executions++;
              child = spawn(
                process.execPath,
                [
                  "-e",
                  `let n=0;const t=setInterval(()=>console.log(++n),25);process.stdin.once("data",()=>{clearInterval(t);process.stdin.destroy()});setTimeout(()=>process.exit(2),20000).unref()`,
                ],
                { windowsHide: true },
              );
              child.stdout!.on("data", (chunk: Buffer) => {
                progress = Number(chunk.toString().trim().split("\n").at(-1));
              });
              child.once("exit", (code) => {
                completed = code === 0;
              });
            }
            return { pid: process.pid, agentPid: child.pid, executions };
          },
          finish() {
            child?.stdin!.end("finish\n");
          },
          snapshot() {
            return { pid: process.pid, agentPid: child?.pid, progress, completed, executions };
          },
        },
      );
      return {
        async attach(socket) {
          await acceptRemoteHostAttachment(socket, {
            type: "lcode-hello",
            version: "fixture",
            platform: "linux",
            arch: "x64",
            pid: process.pid,
            capabilities: { remoteTaskContinuation: true },
          });
          const handle = createStdioServer(services, wrapStdio(socket, socket));
          socket.resume();
          return handle;
        },
        async dispose() {
          if (child && child.exitCode === null) child.kill();
        },
      };
    },
  });
  process.once("SIGTERM", () => {
    void owner.close().then(() => process.exit(0));
  });
} else {
  const socket = await attachRemoteHost({ endpoint, launch: () => launchRemoteHost(endpoint) });
  await bridgeRemoteHost(process.stdin, process.stdout, socket);
}
