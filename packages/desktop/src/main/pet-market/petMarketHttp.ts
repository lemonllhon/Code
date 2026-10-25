const origin = "https://codex-pets.net";
export function codexPetUrl(raw: string) {
  const url = new URL(raw, origin);
  if (url.origin !== origin || url.username || url.password || url.hash)
    throw Error("Invalid Codex Pets source URL");
  return url.href;
}
export function createPetMarketReader(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
) {
  return async (raw: string, cap: number, mimes: string[]) => {
    let url = codexPetUrl(raw);
    const signal = AbortSignal.timeout(30_000);
    for (let hop = 0; hop < 5; hop++) {
      const response = await fetcher(url, { redirect: "manual", credentials: "omit", signal });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location) throw Error("Missing pet market redirect");
        url = codexPetUrl(new URL(location, url).href);
        continue;
      }
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (
        !response.ok ||
        !mime ||
        !mimes.includes(mime) ||
        Number(response.headers.get("content-length")) > cap
      ) {
        await response.body?.cancel();
        throw Error("Pet market response status, format or size limit");
      }
      const reader = response.body?.getReader();
      if (!reader) throw Error("Empty pet market response");
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.length;
          if (size > cap) throw Error("Pet market response size limit");
          chunks.push(chunk.value);
        }
      } finally {
        await reader.cancel();
      }
      return { bytes: Buffer.concat(chunks, size), mime };
    }
    throw Error("Pet market redirect limit");
  };
}
