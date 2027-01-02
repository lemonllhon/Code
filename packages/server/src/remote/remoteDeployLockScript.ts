import { posix } from "node:path";
import { quotePosixPathArg, quotePosixShellArg } from "@lcode/server/remote/posixShell.js";

export interface RemoteDeployLockMarkers {
  acquiredMarker: string;
  heartbeatMarker: string;
  releaseMarker: string;
}

export interface RemoteDeployLockStderrReporter {
  push(chunk: string): void;
  hasObservedContention(): boolean;
}

const LOCK_CONTENTION_STDERR = "[deploy-lock] existing lock directory observed";
const LOCK_STALE_RECLAIMED_STDERR = "[deploy-lock] stale lock directory reclaimed";

export function createRemoteDeployLockStderrReporter(params: {
  lockDir: string;
  staleSeconds: number;
  onWarn: (message: string) => void;
}): RemoteDeployLockStderrReporter {
  let pending = "";
  let observedContention = false;

  const inspectLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    if (line === LOCK_CONTENTION_STDERR && !observedContention) {
      observedContention = true;
      params.onWarn(
        `[deploy-lock] existing lock directory observed (${params.lockDir}); waiting for active deployment to finish or stale lock recovery (${params.staleSeconds}s)...`,
      );
      return;
    }
    if (line === LOCK_STALE_RECLAIMED_STDERR) {
      params.onWarn(`[deploy-lock] reclaimed stale lock directory (${params.lockDir})`);
    }
  };

  return {
    push(chunk: string) {
      const combined = `${pending}${chunk}`;
      const lines = combined.split(/\r?\n/u);
      pending = lines.pop() ?? "";
      for (const line of lines) inspectLine(line);
    },
    hasObservedContention() {
      return observedContention;
    },
  };
}

export function createRemoteDeployLockMarkers(ownerToken: string): RemoteDeployLockMarkers {
  return {
    acquiredMarker: `lcode-deploy-lock-acquired:${ownerToken}`,
    heartbeatMarker: `lcode-deploy-lock-heartbeat:${ownerToken}`,
    releaseMarker: `lcode-deploy-lock-release:${ownerToken}`,
  };
}

function buildRemoteDeployLockScript(params: {
  lockDir: string;
  ownerToken: string;
  acquireTimeoutMs: number;
  holderLeaseSeconds: number;
  staleSeconds: number;
}): string {
  const { lockDir, ownerToken, acquireTimeoutMs, holderLeaseSeconds, staleSeconds } = params;
  const { acquiredMarker, heartbeatMarker, releaseMarker } =
    createRemoteDeployLockMarkers(ownerToken);
  return [
    "set -eu",
    `lock_dir=${quotePosixPathArg(lockDir)}`,
    `owner_token=${quotePosixShellArg(ownerToken)}`,
    'owner_file="$lock_dir/owner"',
    'stale_dir="$lock_dir.stale-$owner_token"',
    `control_file=${quotePosixPathArg(`${lockDir}.control-${ownerToken}`)}`,
    'control_temp="$control_file.tmp"',
    `heartbeat_file=${quotePosixPathArg(`${lockDir}.heartbeat-${ownerToken}`)}`,
    'heartbeat_temp="$heartbeat_file.tmp"',
    `heartbeat_marker=${quotePosixShellArg(heartbeatMarker)}`,
    "control_reader_pid=",
    `mkdir -p ${quotePosixPathArg(posix.dirname(lockDir))}`,
    "cleanup_deploy_lock() {",
    '  if [ -n "${control_reader_pid:-}" ]; then if [ ! -f "$control_file" ]; then kill -KILL "$control_reader_pid" >/dev/null 2>&1 || true; fi; wait "$control_reader_pid" 2>/dev/null || true; fi',
    '  current_owner=$(cat "$owner_file" 2>/dev/null || true)',
    '  if [ "$current_owner" = "$owner_token" ]; then rm -rf "$lock_dir"; fi',
    '  rm -f "$control_file" "$control_temp" "$heartbeat_file" "$heartbeat_temp"',
    "}",
    "trap cleanup_deploy_lock EXIT",
    "trap 'exit 1' HUP INT TERM",
    // 原脚本持锁后在远端每 30s 自主 touch owner_file，不校验客户端是否仍在线；
    // 发生弱网 ECONNRESET 或半开 TCP 时 sshd 不会立刻发 EOF，孤儿脚本会持续续租并废掉过期锁回收。
    // 改为持续读 stdin：仅合法客户端心跳递增本 owner 专属心跳文件序号，EOF 或非心跳立即落盘 control_file 结束持锁。
    "exec 3<&0",
    "(",
    "  hb_seq=0",
    "  control_line=",
    '  while IFS= read -r control_line || [ -n "${control_line:-}" ]; do',
    '    if [ "$control_line" = "$heartbeat_marker" ]; then',
    "      hb_seq=$((hb_seq + 1))",
    '      printf \'%s\\n\' "$hb_seq" > "$heartbeat_temp" && command mv -f "$heartbeat_temp" "$heartbeat_file"',
    "      control_line=",
    "      continue",
    "    fi",
    '    printf %s "$control_line" > "$control_temp"',
    '    command mv -f "$control_temp" "$control_file"',
    "    exit 0",
    "  done",
    '  : > "$control_temp"',
    '  command mv -f "$control_temp" "$control_file"',
    ") <&3 >/dev/null 2>&1 &",
    "control_reader_pid=$!",
    "exec 3<&-",
    `lock_deadline=$(( $(date +%s) + ${Math.ceil(acquireTimeoutMs / 1000)} ))`,
    "reported_contention=0",
    "while :; do",
    '  if [ -f "$control_file" ]; then echo "[deploy-lock] connection ended while waiting for lock" >&2; exit 1; fi',
    `  if [ "$(date +%s)" -ge "$lock_deadline" ]; then echo ${quotePosixShellArg(`[deploy-lock] remote lock acquisition timed out after ${acquireTimeoutMs}ms (waiter=${ownerToken}); check for an ongoing remote deployment or upload before retrying`)} >&2; exit 1; fi`,
    '  if mkdir "$lock_dir" 2>/dev/null; then break; fi',
    // 普通文件不是持有者；不能在过期锁回收时移动并删除用户文件。
    '  if [ -f "$lock_dir" ]; then echo "[deploy-lock] lock path exists but is not a directory" >&2; exit 1; fi',
    '  if [ ! -d "$lock_dir" ]; then sleep 1; continue; fi',
    '  if [ "$reported_contention" = 0 ]; then echo "[deploy-lock] existing lock directory observed" >&2; reported_contention=1; fi',
    '  lock_mtime=$({ stat -c %Y "$owner_file" || stat -f %m "$owner_file" || stat -c %Y "$lock_dir" || stat -f %m "$lock_dir"; } 2>/dev/null || printf 0)',
    "  lock_now=$(date +%s)",
    `  if [ "$lock_mtime" -gt 0 ] && [ $((lock_now - lock_mtime)) -ge ${staleSeconds} ]; then`,
    '    if command mv "$lock_dir" "$stale_dir" 2>/dev/null; then rm -rf "$stale_dir"; echo "[deploy-lock] stale lock directory reclaimed" >&2; fi',
    "    continue",
    "  fi",
    "  sleep 1",
    "done",
    'printf %s "$owner_token" > "$owner_file"',
    `printf '%s\\n' ${quotePosixShellArg(acquiredMarker)}`,
    "last_hb_seq=0",
    "last_hb_at=$(date +%s)",
    'while [ ! -f "$control_file" ]; do',
    '  if [ "$(cat "$owner_file" 2>/dev/null || true)" != "$owner_token" ]; then echo "[deploy-lock] owner changed while holding lock" >&2; exit 1; fi',
    "  lock_now=$(date +%s)",
    '  if [ "$lock_now" -lt "$last_hb_at" ]; then last_hb_at="$lock_now"; fi',
    '  seen_hb_seq=$(cat "$heartbeat_file" 2>/dev/null || printf 0)',
    "  case \"$seen_hb_seq\" in ''|*[!0-9]*) seen_hb_seq=0 ;; esac",
    '  if [ "$seen_hb_seq" -gt "$last_hb_seq" ]; then',
    '    touch -c "$owner_file"',
    '    last_hb_seq="$seen_hb_seq"',
    '    last_hb_at="$lock_now"',
    `  elif [ $((lock_now - last_hb_at)) -ge ${holderLeaseSeconds} ]; then`,
    `    echo ${quotePosixShellArg(`[deploy-lock] client heartbeat lease expired after ${holderLeaseSeconds}s`)} >&2`,
    "    exit 1",
    "  fi",
    "  sleep 1",
    "done",
    'release_marker=$(cat "$control_file")',
    // EOF 同样结束当前 owner；释放只做 owner 比对，绝不清理其他连接的锁。
    'if [ -z "$release_marker" ]; then exit 0; fi',
    `if [ "$release_marker" != ${quotePosixShellArg(releaseMarker)} ]; then echo ${quotePosixShellArg("[deploy-lock] invalid release marker")} >&2; exit 1; fi`,
  ].join("\n");
}

function encodePosixOctal(value: string): string {
  return Array.from(
    Buffer.from(value, "utf8"),
    (byte) => `\\${byte.toString(8).padStart(3, "0")}`,
  ).join("");
}

export function buildRemoteDeployLockCommand(params: {
  lockDir: string;
  ownerToken: string;
  acquireTimeoutMs: number;
  holderLeaseSeconds: number;
  staleSeconds: number;
}): string {
  const scriptPath = `${params.lockDir}.holder-${params.ownerToken}.sh`;
  const script = buildRemoteDeployLockScript(params);
  // 历史 WSL 默认 Shell 重解析问题由 Backend 的 --exec 统一修复。
  // 锁仍按字节落盘执行，保留 stdin 给心跳与 release marker；不能依靠此局部编码替代 transport 的参数保证。
  // 锁脚本只使用 POSIX 语法，显式用 sh 执行，兼容 Alpine/BusyBox 等没有 bash 的远端。
  return [
    "set -eu",
    `mkdir -p ${quotePosixPathArg(posix.dirname(scriptPath))}`,
    `printf '%b' ${quotePosixShellArg(encodePosixOctal(script))} > ${quotePosixPathArg(scriptPath)}`,
    `trap ${quotePosixShellArg(`rm -f ${quotePosixPathArg(scriptPath)}`)} EXIT HUP INT TERM`,
    `sh ${quotePosixPathArg(scriptPath)}`,
  ].join("\n");
}
