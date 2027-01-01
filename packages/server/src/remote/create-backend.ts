import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import type { RemoteTarget } from "@lcode/shared";
import type { IRemoteBackend } from "./backend.js";
import type { SSHBackendOptions } from "./ssh-backend.js";

export interface RemoteBackendOptions {
  sshProxy?: SSHBackendOptions["openSocket"];
}

export async function createRemoteBackend(
  target: RemoteTarget,
  options: RemoteBackendOptions = {},
): Promise<IRemoteBackend> {
  switch (target.kind) {
    case "ssh": {
      // Web 等没有本机进程工厂的入口不能把 Access 请求静默降级为直连。
      if (target.cloudflareAccess) {
        if (target.useProxy || target.proxyProfileId !== undefined)
          throw new Error("Cloudflare Access 不能与设置代理同时使用");
        if (!options.sshProxy) throw new Error("Cloudflare Access 需要桌面端本机隧道支持");
      }
      if (target.useProxy && !options.sshProxy)
        throw new Error("SSH 代理模式需要本地主机的代理配置");
      const { SSHBackend } = await import("./ssh-backend.js");
      let privateKey: string | Buffer | undefined;
      if (target.privateKeyPath) {
        const keyPath = target.privateKeyPath.replace(/^~/, homedir());
        privateKey = await readFile(keyPath);
      }

      return new SSHBackend({
        host: target.host,
        port: target.port,
        username: target.username,
        password: target.password,
        privateKeyPath: target.privateKeyPath,
        privateKeyPassphrase: target.privateKeyPassphrase,
        privateKey,
        cloudflareAccess: target.cloudflareAccess,
        openSocket: target.useProxy || target.cloudflareAccess ? options.sshProxy : undefined,
      });
    }
    case "wsl": {
      const { WSLBackend } = await import("./wsl-backend.js");
      return new WSLBackend(target);
    }
    case "docker": {
      const { DockerBackend } = await import("./docker-backend.js");
      return new DockerBackend(target);
    }
  }
}
