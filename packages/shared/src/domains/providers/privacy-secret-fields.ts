/** 按 Magpie fieldvalue/json 的边界原生适配；不将协议键名传入业务字段检测。 */
export function privacySecretField(name: string): boolean {
  const key = name.replace(/[^a-z0-9]/giu, "").toLowerCase();
  if (
    /(?:publickey|example|expires|expiry|expiration|length|count|limit|budget|maxtokens|mintokens)$/u.test(
      key,
    )
  )
    return false;
  return (
    /(?:apikey|accesskey|privatekey|secretkey|password|passwd|passphrase|token|secret|pgpassword|mysqlpwd)$/u.test(
      key,
    ) ||
    key === "authorization" ||
    /^(?:xauthkey|xauthuserservicekey)$/u.test(key)
  );
}

export function privacySecretValue(value: string, literal = false): boolean {
  if (!value.trim() || /^(?:null|undefined|true|false|none|redacted|\*+|<[^>]+>)$/iu.test(value))
    return false;
  if (/^(?:get|read|load|fetch|resolve|create|set|check)_[a-z_]+(?:_v\d+)?$/u.test(value))
    return false;
  // 原因：赋值里的环境引用、版本和文件路径是公开代码，不是凭据原值；空字段也不能吞下一赋值。
  return (
    !/^(?:(?:process\.env|os\.environ|import\.meta\.env)\b|\$\{?|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\(|(?:\.{0,2}\/|[A-Z]:\\)|v?\d+(?:\.\d+){1,3}$|\d{4}-\d\d-\d\d(?:T|$)|[A-Za-z_]\w*\s*[:=])/u.test(
      value,
    ) &&
    // 引号值与结构化业务字段是字面量，含点密码不能误判为未加引号的代码成员引用。
    (literal || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/u.test(value)) &&
    !/^[\w./\\-]+\.(?:ts|js|json|txt|env|yaml|yml|pem)(?::\d+)?$/iu.test(value)
  );
}

export function findPrivacyFields(
  text: string,
): { start: number; end: number; value: string; kind: string }[] {
  const spans = [];
  // 水平空白不跨行；完整引号值包含转义，避免只遮住密码的第一个词。
  const fields =
    /(?:["']?)([A-Za-z_][A-Za-z0-9_.-]{0,160})(?:["']?)[\t ]*[:=][\t ]*(?:"((?:\\[^\r\n]|[^"\\\r\n]){1,20000})"|'((?:\\[^\r\n]|[^'\\\r\n]){1,20000})'|([^\s"'`,;}\]]{1,2048}))/dgu;
  for (const match of text.matchAll(fields)) {
    if (!privacySecretField(match[1]!)) continue;
    const group = match[2] !== undefined ? 2 : match[3] !== undefined ? 3 : 4;
    const value = match[group]!;
    if (/^(?:proxy-)?authorization$/iu.test(match[1]!) && /^(?:Bearer|Basic)$/iu.test(value))
      continue;
    if (!privacySecretValue(value, group !== 4)) continue;
    const [start, end] = match.indices![group]!;
    spans.push({ start, end, value, kind: "CREDENTIAL" });
    if (spans.length > 20_000) throw new Error("Privacy match budget exceeded");
  }
  return spans;
}
