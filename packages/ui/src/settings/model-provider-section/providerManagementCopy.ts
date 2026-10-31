import { useLCodeIntl } from "@/i18n/IntlProvider.js";
export function useProviderManagementCopy() {
  const { intl } = useLCodeIntl();
  return (key: string) => intl.formatMessage({ id: `settings.providerManagement.${key}` });
}
