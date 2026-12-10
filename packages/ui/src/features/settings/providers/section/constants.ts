import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { getProviderFormLabel } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
export const resolveModelProviderDisplayName = getProviderFormLabel;
export type ModelProviderNavItem = {
  key: string;
  type: "custom";
  label: string;
  provider: ProviderSettingsFormProvider;
  statusActive: boolean;
};
type ModelProviderNavGroupId = "preset" | "custom";
export interface ModelProviderNavGroup {
  id: ModelProviderNavGroupId;
  title: string;
  items: ModelProviderNavItem[];
}
