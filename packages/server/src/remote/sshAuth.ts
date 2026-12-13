import type { ConnectConfig } from "ssh2";

export const SSH_READY_TIMEOUT_MS = 60_000;
export const SSH_KEEPALIVE_INTERVAL_MS = 15_000;
export const SSH_KEEPALIVE_COUNT_MAX = 3;

interface SSHConnectConfigInput {
  host: string;
  port?: number;
  username: string;
  privateKey?: string | Buffer;
  passphrase?: string;
  password?: string;
  agent?: string;
}

function isMissingPrivateKeyPassphraseMessage(message: string): boolean {
  return /encrypted .*private .*key detected, but no passphrase given/i.test(message);
}

function isInvalidPrivateKeyPassphraseMessage(message: string): boolean {
  return /(bad passphrase|key integrity check failed|unable to authenticate data)/i.test(message);
}

export function buildSSHConnectConfig(input: SSHConnectConfigInput): ConnectConfig {
  const hasPassword = typeof input.password === "string" && input.password.length > 0;

  // 密码登录场景里如果无条件带上 SSH_AUTH_SOCK，ssh2 会先走 agent 公钥尝试。
  // 某些主机 MaxAuthTries 很小，公钥阶段就会把认证次数耗尽，导致正确密码也无法进入认证。
  // 这里改成“显式传入 agent 才启用”；否则密码模式默认禁用隐式 agent。
  const resolvedAgent = input.agent ?? (hasPassword ? undefined : process.env["SSH_AUTH_SOCK"]);

  return {
    host: input.host,
    port: input.port ?? 22,
    username: input.username,
    privateKey: input.privateKey,
    passphrase: input.passphrase,
    password: hasPassword ? input.password : undefined,
    agent: resolvedAgent,
    // ssh2 默认 readyTimeout 是 20s，公网弱网或服务端抖动时容易误判超时。
    // 这里显式放宽连接握手超时，既给真实慢连接机会，也让错误归一化能和实际配置保持一致。
    readyTimeout: SSH_READY_TIMEOUT_MS,
    // SSH 项目空闲后如果被 NAT、防火墙或服务端静默断开，stdio channel 不一定会立刻 close。
    // 启用 SSH-level keepalive，让 ssh2 在连续无响应后主动触发 error/close，避免 UI 任务长期卡在 loading。
    keepaliveInterval: SSH_KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: SSH_KEEPALIVE_COUNT_MAX,
    // 一些 SSH 服务端只开启 keyboard-interactive（challenge-response）而关闭 plain password。
    // 开启 tryKeyboard + 交互回调后，同一份密码可以覆盖这类主机，避免“命令行可登录、应用里认证失败”。
    tryKeyboard: hasPassword,
  };
}

export function createKeyboardInteractiveResponder(password?: string) {
  return (
    _name: string,
    _instructions: string,
    _lang: string,
    prompts: Array<{ prompt: string; echo: boolean }>,
    finish: (responses: string[]) => void,
  ) => {
    if (!password || prompts.length === 0) {
      finish([]);
      return;
    }

    finish(prompts.map(() => password));
  };
}

export function normalizeSSHConnectError(error: unknown): Error {
  if (
    typeof error === "object" &&
    error !== null &&
    "level" in error &&
    (error as { level?: string }).level === "client-authentication"
  ) {
    return new Error("SSH 认证失败：请检查用户名、密码或私钥配置", { cause: error });
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "level" in error &&
    (error as { level?: string }).level === "client-timeout"
  ) {
    // 根因：ssh2 在握手超时与就绪后的 keepalive 探测无响应时都会抛出 level="client-timeout"。
    // 修复依据：若错误消息已明确指向 keepalive，不能误报为 60 秒建连握手超时。
    if (error instanceof Error && /keepalive/i.test(error.message)) {
      return new Error("SSH 保活探测超时：远端连接已中断，请检查网络稳定性或服务器负载", {
        cause: error,
      });
    }
    return new Error(
      `SSH 连接握手超时：未能在 ${SSH_READY_TIMEOUT_MS / 1000} 秒内建立 SSH 会话，请检查网络、服务器 SSH 服务或终端 SSH 配置差异`,
      { cause: error },
    );
  }

  if (error instanceof Error) {
    if (/Connection lost before handshake/i.test(error.message)) {
      // 终端可连接并不证明 ssh2 使用了相同的 OpenSSH 配置；握手前关闭不能误报为密码错误。
      return new Error(
        "SSH 握手完成前连接被关闭：请对比终端使用的目标端口、代理及 SSH 配置，并查看连接阶段日志",
        { cause: error },
      );
    }
    // ssh2 对不同私钥格式（OpenSSH 旧/新格式、PPK）会返回不同文案。
    // 之前仅匹配单一字符串，导致部分“缺少口令/口令错误”场景泄露底层错误文本，用户难以判断应输入哪种凭据。
    // 这里改为模式化归一化，把同类错误稳定映射成产品语义提示，便于用户直接修正输入。
    if (isMissingPrivateKeyPassphraseMessage(error.message)) {
      return new Error("SSH 私钥需要口令：检测到加密私钥，但当前未提供私钥口令");
    }
    if (isInvalidPrivateKeyPassphraseMessage(error.message)) {
      return new Error("SSH 私钥口令错误：无法解密私钥，请检查私钥口令是否正确");
    }
    return error;
  }

  if (typeof error === "string" && error.length > 0) {
    return new Error(error);
  }

  return new Error("SSH 连接失败");
}

export function normalizeSSHSessionError(error: unknown): Error {
  // 根因：SSH 会话进入 ready 后发生的 client-timeout 来自 keepalive 探测超时，而非初始 60s 建连握手失败。
  // 修复依据：已建连会话按运行期保活断连归一化，避免误报“未能在 60 秒内建立 SSH 会话”。
  if (
    typeof error === "object" &&
    error !== null &&
    "level" in error &&
    (error as { level?: string }).level === "client-timeout"
  ) {
    return new Error("SSH 保活探测超时：远端连接已中断，请检查网络稳定性或服务器负载", {
      cause: error,
    });
  }
  return normalizeSSHConnectError(error);
}

export function formatSSHFailureDiagnostic(
  error: unknown,
  options: { postReady: boolean; stage: string; startedAt: number; readyAt: number },
): string {
  const details = error as {
    code?: unknown;
    level?: unknown;
    cause?: { code?: unknown; level?: unknown };
  } | null;
  const safe = (value: unknown) =>
    typeof value === "string" && /^[\w-]{1,64}$/.test(value) ? value : "unknown";
  const code = safe(details?.code ?? details?.cause?.code);
  const level = safe(details?.level ?? details?.cause?.level);
  if (options.postReady) {
    const baseAt = options.readyAt > 0 ? options.readyAt : options.startedAt;
    return `[ssh] session disconnected code=${code} level=${level} sessionElapsedMs=${Math.max(0, Date.now() - baseAt)}`;
  }
  return `[ssh] connection failed stage=${options.stage} code=${code} level=${level} elapsedMs=${Math.max(0, Date.now() - options.startedAt)}`;
}

export function logSSHFailureDiagnostic(
  error: unknown,
  options: { postReady: boolean; stage: string; startedAt: number; readyAt: number },
): void {
  const line = formatSSHFailureDiagnostic(error, options);
  if (options.postReady) console.warn(line);
  else console.error(line);
}
