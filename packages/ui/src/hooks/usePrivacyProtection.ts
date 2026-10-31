import { useState } from "react";
import { useSettings } from "./useSettingService.js";
import { useServices } from "./useServices.js";
/** 全局唯一开关写入原设置 owner；不绑定当前供应商、模型或连接方式。 */
export function usePrivacyProtection() {
  const { settingService: service } = useServices();
  const { settings, update, error } = useSettings();
  const [owned, setOwned] = useState({ service, busy: false, failed: false });
  const state = owned.service === service ? owned : { busy: false, failed: false };
  return {
    enabled: settings?.privacyProtectionEnabled === true,
    loaded: settings !== null,
    busy: state.busy,
    error: state.failed || Boolean(error),
    async setEnabled(enabled: boolean) {
      if (state.busy || !settings) return;
      setOwned({ service, busy: true, failed: false });
      try {
        await update({ privacyProtectionEnabled: enabled });
        setOwned({ service, busy: false, failed: false });
      } catch {
        setOwned({ service, busy: false, failed: true });
      }
    },
  };
}
