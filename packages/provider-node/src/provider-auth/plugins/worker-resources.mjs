import childProcess from "node:child_process";
import http from "node:http";
export function trackWorkerResources({ check, scopes, children, servers, send }) {
  // Each account runs in a disposable worker. Track vendor-owned callback servers
  // and CLI children so cancellation cannot leave a login process running.
  for (const method of ["spawn", "execFile"]) {
    const original = childProcess[method];
    childProcess[method] = (...args) => {
      check();
      scopes.getStore()?.controller.signal.throwIfAborted();
      const network = scopes.getStore()?.network;
      if (network) {
        const index = Array.isArray(args[1]) ? 2 : 1;
        const originalOptions = args[index] && typeof args[index] === "object" ? args[index] : {};
        // 新连接撤销 CA/代理时不能从 Host 或旧 CLI 环境重新继承；只改此子进程的环境。
        const controlled = /^(?:https?_proxy|all_proxy|no_proxy|node_extra_ca_certs)$/i;
        const env = {
          ...Object.fromEntries(
            Object.entries({ ...process.env, ...originalOptions.env }).filter(
              ([key]) => !controlled.test(key),
            ),
          ),
          HTTP_PROXY: network.httpProxy ?? "",
          HTTPS_PROXY: network.httpProxy ?? "",
          ALL_PROXY: "",
          http_proxy: network.httpProxy ?? "",
          https_proxy: network.httpProxy ?? "",
          all_proxy: "",
          NO_PROXY: network.noProxy ?? "",
          no_proxy: network.noProxy ?? "",
          ...(network.caCertPath ? { NODE_EXTRA_CA_CERTS: network.caCertPath } : {}),
        };
        // 插件的 CLI 授权同样属于选中供应商出口；不能继承 Host 的另一代理。
        if (args[index] && typeof args[index] !== "object") args.splice(index, 0, { env });
        else args[index] = { ...originalOptions, env };
      }
      const child = original(...args);
      children.add(child);
      // 只报告实际创建的进程；父 transport 独占清理账本，异常退出也能回收孙进程。
      if (child.pid) send({ kind: "child-start", id: child.pid });
      child.once("close", () => {
        children.delete(child);
        if (child.pid) send({ kind: "child-exit", id: child.pid });
      });
      return child;
    };
  }
  const createServer = http.createServer;
  http.createServer = (...args) => {
    check();
    scopes.getStore()?.controller.signal.throwIfAborted();
    const server = createServer(...args);
    servers.add(server);
    server.once("close", () => servers.delete(server));
    return server;
  };
}
