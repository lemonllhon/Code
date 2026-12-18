import { replacePinned } from "./vendor-source-patch.mjs";
import { patchTraeP1 } from "./vendor-trae-p1-1218-patch.mjs";

// access 与 refresh 的有效期是两种事实。只在厂商给出 refresh 的明确期限时提前换取下一代。
export function patchTraeEarlyRenewal(source) {
  source = replacePinned(
    source,
    "function jwtExp(token) {",
    `function refreshLifetime(raw, previous, same) {
  const now = Date.now(), named = whenOf(raw)
  const end = named > now ? named : same ? previous?.refreshExpiresAt || 0 : 0
  if (!end) return { refreshExpiresAt: 0, refreshDueAt: 0 }
  // 同一 refresh token 与同一截止时间已经尝试续期，不再为它重复轮换。
  const settled = same && end <= (previous?.refreshExpiresAt || 0)
  const lead = Math.min(DAY, Math.floor((end - now) / 2))
  return { refreshExpiresAt: end, refreshDueAt: settled ? 0 : end - lead }
}
function jwtExp(token) {`,
  );
  source = replacePinned(
    source,
    "    expires: s.expires || jwtExp(s.token) || Date.now() + DAY,",
    "    expires: s.expires || jwtExp(s.token) || Date.now() + DAY,\n    refreshExpiresAt: s.refreshExpiresAt || 0, refreshDueAt: s.refreshDueAt || 0,",
  );
  source = replacePinned(
    source,
    "    expires: Number(auth.expires) || 0,",
    "    expires: Number(auth.expires) || 0,\n    refreshExpiresAt: Number(auth.refreshExpiresAt) || 0, refreshDueAt: Number(auth.refreshDueAt) || 0,",
  );
  source = replacePinned(
    source,
    "    expires: whenOf(jwt.TokenExpireAt ?? jwt.tokenExpireAt),",
    "    expires: whenOf(jwt.TokenExpireAt ?? jwt.tokenExpireAt),\n    ...refreshLifetime(jwt.RefreshExpireAt ?? jwt.refreshExpireAt ?? q.get('refreshExpireAt')),",
  );
  const edge = "expires: whenOf(r.TokenExpireAt ?? r.tokenExpireAt) || jwtExp(token),";
  if (source.split(edge).length !== 3) throw new Error("Trae renewal expiry sources changed");
  source = source.replaceAll(
    edge,
    edge + "\n        refreshEnd: r.RefreshExpireAt ?? r.refreshExpireAt,",
  );
  source = replacePinned(
    source,
    "s = { ...s, ...x, uid:",
    "s = { ...s, ...x, ...refreshLifetime(x.refreshEnd, s, false), uid:",
  );
  source = replacePinned(
    source,
    "s = { ...s, token: x.token, refresh: x.refresh, expires: x.expires || s.expires }",
    "s = { ...s, ...refreshLifetime(x.refreshEnd, s, x.refresh === s.refresh), token: x.token, refresh: x.refresh, expires: x.expires || s.expires }",
  );
  source = replacePinned(
    source,
    "const got = { ...a, token: x.token,",
    "const got = { ...a, ...refreshLifetime(x.refreshEnd, a, x.refresh === a.refresh), token: x.token,",
  );
  source = replacePinned(
    source,
    "      expires: s.expires,",
    "      expires: s.expires,\n      refreshExpiresAt: s.refreshExpiresAt || 0, refreshDueAt: s.refreshDueAt || 0,",
  );
  source = replacePinned(
    source,
    "const readAt = new Map()",
    "const readAt = new Map()\n  const earlyRefused = new Set()",
  );
  source = replacePinned(
    source,
    "if (!a.expires || a.expires - Date.now() > EARLY_MS || !a.refresh) return a",
    `const accessDue = a.expires > 0 && a.expires - Date.now() <= EARLY_MS
    const refreshDue = a.refreshDueAt > 0 && a.refreshDueAt <= Date.now() && !earlyRefused.has(a.refresh)
    if (!a.refresh || (!accessDue && !refreshDue)) return a`,
  );
  source = replacePinned(
    source,
    "      if (!(e instanceof Expired) && a.expires > Date.now()) return a",
    `      if (!accessDue && refreshDue && a.expires > Date.now()) {
        if (e instanceof Expired) earlyRefused.add(a.refresh)
        return a
      }
      if (!(e instanceof Expired) && a.expires > Date.now()) return a`,
  );
  return patchTraeP1(source);
}
