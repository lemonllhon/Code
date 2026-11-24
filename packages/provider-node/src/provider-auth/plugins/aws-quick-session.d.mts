import type { AuthGrant } from "../driver.js";
export interface QuickSession {
  tenant_url: string;
  ws_host: string;
  jwt: string;
  usable_until: number;
  email?: string;
  aws_account_id?: string;
  user_info?: Record<string, unknown>;
  tokens?: Record<string, unknown>;
  client?: Record<string, unknown>;
  [key: string]: unknown;
}
export interface QuickGrant extends AuthGrant {
  type: "oauth";
  access: string;
  accountId: string;
  refresh: string;
  expires: number;
  source: "oauth" | "desktop";
  quickSession: Record<string, unknown>;
}
export function quickIdentity(session: QuickSession): string;
export function quickDeviceId(accountId: string): string;
export function quickGrant(
  session: QuickSession,
  source?: "oauth" | "desktop",
  expected?: string,
): QuickGrant;
export function sessionFromQuickGrant(grant: AuthGrant): QuickSession;
export function quickDiscovery(value?: string): Record<string, string> | undefined;
