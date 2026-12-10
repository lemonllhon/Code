/** 随现有 bundle 内嵌，避免安装态或远端依赖源码文件；私有 IPC 不进入业务协议。 */
export const POSIX_SERVICE_GUARDIAN_SOURCE = String.raw`
const {spawn, execFile} = require('node:child_process');
const nonce = process.argv[1];
const TERM_GRACE_MS = 1000;
const QUERY_TIMEOUT_MS = 750;
const POLL_MS = 25;
let started = false;
let stopping = false;

function emptyGroup() {
  return new Promise(resolve => {
    const query = execFile('ps', ['-ax', '-o', 'pid=,pgid=,stat='], {
      encoding: 'utf8', timeout: QUERY_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024,
      env: {...process.env, LC_ALL: 'C'}
    }, (error, stdout) => {
      if (error || !stdout.trim()) return resolve(false);
      let observedSelf = false;
      let active = false;
      for (const line of stdout.trim().split(/\r?\n/)) {
        const fields = line.trim().split(/\s+/);
        const pid = Number(fields[0]);
        const group = Number(fields[1]);
        if (fields.length !== 3 || !Number.isInteger(pid) || pid < 0) return resolve(false);
        // 系统 PID 0 不是用户服务；不能让它把完整的 macOS 进程表误判为查询失败。
        if (pid === 0) continue;
        if (!Number.isInteger(group) || group < 0) return resolve(false);
        if (pid === process.pid) observedSelf = group === process.pid;
        if (group === process.pid && pid !== process.pid && pid !== query.pid &&
            !fields[2].startsWith('Z')) active = true;
      }
      resolve(observedSelf && !active);
    });
  });
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  // 组长始终由本启动器持有，负 PGID 不会在核验与发送信号之间被复用。
  const force = setTimeout(() => {
    try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exit(1); }
  }, TERM_GRACE_MS);
  try { process.kill(-process.pid, 'SIGTERM'); } catch { /* 仍由强制组回收及 Host 核验结算。 */ }
  void (async () => {
    while (true) {
      if (await emptyGroup()) {
        clearTimeout(force);
        process.exit(code);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  })();
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stop());
process.on('disconnect', () => stop());
process.on('message', message => {
  if (!message || typeof message !== 'object' || message.nonce !== nonce) return;
  if (message.kind === 'stop' && Object.keys(message).every(key => ['kind', 'nonce'].includes(key))) {
    stop();
    return;
  }
  if (message.kind !== 'start' || started || stopping ||
      !Object.keys(message).every(key => ['kind', 'nonce', 'argv', 'cwd', 'env'].includes(key)) ||
      !Array.isArray(message.argv) || !message.argv.length ||
      !message.argv.every(value => typeof value === 'string') ||
      typeof message.cwd !== 'string' || !message.cwd ||
      !message.env || Array.isArray(message.env) || typeof message.env !== 'object' ||
      !Object.values(message.env).every(value => typeof value === 'string')) return;
  started = true;
  const [command, ...args] = message.argv;
  const root = spawn(command, args, {
    cwd: message.cwd, env: message.env, shell: false, detached: false,
    stdio: ['ignore', 'inherit', 'inherit']
  });
  const finish = code => {
    if (process.connected) process.send({kind: 'root-exit', nonce}, () => {});
    stop(code);
  };
  root.once('error', () => finish(1));
  root.once('exit', code => finish(code ?? 1));
});
`;
