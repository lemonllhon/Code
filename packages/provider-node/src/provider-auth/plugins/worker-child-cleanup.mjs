/** 子树仍由父 transport 拥有；这里只关联一次请求和物理清理 ACK。 */
export function createWorkerChildCleanup(send) {
  const pending = new Map();
  return {
    stop(id) {
      if (!Number.isSafeInteger(id) || id <= 0)
        return Promise.reject(new Error("Invalid child cleanup request"));
      if (!pending.has(id)) {
        const result = Promise.withResolvers();
        pending.set(id, result);
        send({ kind: "child-stop", id });
      }
      return pending.get(id).promise;
    },
    receive(message) {
      if (message.kind !== "child-stopped") return false;
      const result = pending.get(message.id);
      pending.delete(message.id);
      if (message.failed) result?.reject(new Error("Provider child process cleanup failed"));
      else result?.resolve();
      return true;
    },
  };
}
