import { readPluginIconFile } from "@lcode/adapters/plugins";
import type { PluginStoreListing } from "@lcode/contracts";

export async function resolvePluginListingIcon(
  icon: string | undefined,
  cacheRoot: string | undefined,
): Promise<string | undefined> {
  const source = icon?.trim();
  if (!source) return undefined;
  if (source.startsWith("https://")) return source;
  return cacheRoot ? readPluginIconFile(cacheRoot, source) : undefined;
}

export async function projectPluginListingIcon(
  listing: PluginStoreListing | undefined,
  cacheRoot?: string,
): Promise<PluginStoreListing | undefined> {
  if (!listing?.icon) return listing;
  const { icon: declaredIcon, ...fields } = listing;
  const icon = await resolvePluginListingIcon(declaredIcon, cacheRoot);
  if (icon) return { ...fields, icon };
  return Object.keys(fields).length > 0 ? fields : undefined;
}
