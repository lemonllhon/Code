/** HTTP 头名不区分大小写；后来的值替换旧值，避免不同大小写被 SDK 拼成重复头。 */
export function mergeModelRequestHeaders(
  ...sources: (Readonly<Record<string, string>> | undefined)[]
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const source of sources) {
    for (const [name, value] of Object.entries(source ?? {})) {
      for (const existing of Object.keys(headers)) {
        if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
      }
      headers[name] = value;
    }
  }
  return headers;
}

export function withModelRequestHeaderOverrides(
  fetch: typeof globalThis.fetch,
  overrides: Readonly<Record<string, string>> | undefined,
): typeof globalThis.fetch {
  const entries = Object.entries(overrides ?? {});
  if (!entries.length) return fetch;
  return (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    // SDK 会追加自己的 User-Agent。发出前按 HTTP 头名覆盖，确保使用配置的完整值。
    for (const [name, value] of entries) headers.set(name, value);
    return fetch(input, { ...init, headers });
  };
}
