import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { threadId as currentThreadId } from "node:worker_threads";

const TICKET = /^(\d+)-(\d+)-([\da-z-]+)\.json$/;
const OWNER = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const check = (signal) => signal?.throwIfAborted();
const executable = async (bin) => {
  try {
    return (await fs.stat(bin)).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function cleanupOwner(bin, tag) {
  if (!OWNER.test(tag)) return;
  const directory = path.dirname(bin);
  for (const name of [`.agy-download-${tag}`, `.agy-stage-${tag}`, `.agy-stage-${tag}.exe`])
    await fs.rm(path.join(directory, name), { force: true });
  const old = path.join(directory, `.old-${tag}.exe`);
  try {
    if (!(await executable(bin))) await fs.rename(old, bin);
    else await fs.rm(old, { force: true });
  } catch (error) {
    if (!["ENOENT", "EPERM", "EACCES"].includes(error?.code)) throw error;
  }
}

async function tickets(directory, bin) {
  const found = [];
  for (const name of await fs.readdir(directory)) {
    const pending = name.endsWith(".pending");
    const parts = TICKET.exec(pending ? name.slice(0, -8) : name);
    if (!parts) continue;
    const file = path.join(directory, name);
    // 每个持有者使用唯一文件；只回收死亡进程的这一份，避免删掉刚接手的活锁。
    if (!alive(Number(parts[1]))) {
      await cleanupOwner(bin, parts[3]);
      await fs.rm(file, { force: true });
      await fs.rm(file + ".pending", { force: true });
      continue;
    }
    if (pending) continue;
    try {
      const record = JSON.parse(await fs.readFile(file, "utf8"));
      const number = Number.isSafeInteger(record.ticket) && record.ticket > 0 ? record.ticket : 0;
      found.push({ name, ticket: number });
    } catch (error) {
      if (error?.code !== "ENOENT") found.push({ name, ticket: 0 });
    }
  }
  return found;
}

export async function acquireManagedAgyLock(bin, signal, pollMs, tag) {
  const directory = bin + ".install-lock";
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const name = `${process.pid}-${currentThreadId}-${tag}.json`;
  const file = path.join(directory, name);
  const pending = file + ".pending";
  const release = async () => {
    await fs.rm(file, { force: true });
    await fs.rm(pending, { force: true });
  };
  try {
    check(signal);
    // Bakery 的 choosing 阶段先可见，再读取最大票号；新加入者不能越过正在安装的 owner。
    await fs.writeFile(file, JSON.stringify({ ticket: null }), { flag: "wx", mode: 0o600 });
    const highest = (await tickets(directory, bin)).reduce(
      (max, entry) => Math.max(max, entry.ticket),
      0,
    );
    if (highest >= Number.MAX_SAFE_INTEGER)
      throw new Error("the Antigravity CLI install lock has an invalid ticket");
    const number = highest + 1;
    await fs.writeFile(pending, JSON.stringify({ ticket: number }), { flag: "wx", mode: 0o600 });
    await fs.rename(pending, file);
    for (;;) {
      check(signal);
      const blocked = (await tickets(directory, bin)).some(
        (entry) =>
          entry.name !== name &&
          (entry.ticket === 0 ||
            entry.ticket < number ||
            (entry.ticket === number && entry.name < name)),
      );
      if (!blocked) return release;
      await delay(pollMs, undefined, { signal });
    }
  } catch (error) {
    await release();
    throw error;
  }
}

/** Only the Host transport may call this, after it has observed that Worker exit. */
export async function releaseManagedAgyLocks({ bin, pid = process.pid, threadId }) {
  if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isSafeInteger(threadId) || threadId < 0)
    return;
  const directory = bin + ".install-lock";
  let names;
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  for (const name of names) {
    const parts = TICKET.exec(name.endsWith(".pending") ? name.slice(0, -8) : name);
    if (parts && Number(parts[1]) === pid && Number(parts[2]) === threadId) {
      await cleanupOwner(bin, parts[3]);
      await fs.rm(path.join(directory, name), { force: true });
    }
  }
}
