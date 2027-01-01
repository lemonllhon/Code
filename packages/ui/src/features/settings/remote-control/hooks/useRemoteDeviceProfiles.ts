import { useMemo, useRef } from "react";
import type { RemoteTarget, RemoteWorkspaceSessionEntry } from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import {
  createRemoteDeviceProfileCommands,
  type RemoteDeviceConnectionIntent,
} from "./remoteDeviceProfileCommands.js";

export type { RemoteDeviceConnectionIntent } from "./remoteDeviceProfileCommands.js";

/** 凭据由原 CredentialService 持有；连接配置仅提交引用，原样重试复用 operationId。 */
export function useRemoteDeviceProfiles(history: readonly RemoteWorkspaceSessionEntry[]) {
  const { intl } = useLCodeIntl();
  const services = useBaseWorkspaceServices();
  const settings = useSettings(services);
  const { mutateRemoteDevice } = settings;
  const historyRef = useRef(history);
  historyRef.current = history;
  const commands = useMemo(
    () =>
      createRemoteDeviceProfileCommands({
        getRemoteSessions: () => historyRef.current,
        getSettings: () => services.settingService.get(),
        load: (key) => services.credentialService.load(key),
        save: (key, value) => services.credentialService.save(key, value),
        remove: (key) => services.credentialService.delete(key),
        warn: (message, error) => logger.warn(message, { error }),
        mutate: mutateRemoteDevice,
      }),
    [services, mutateRemoteDevice],
  );
  return {
    settings: settings.settings,
    removeProfile: commands.removeProfile,
    saveConnected: (target: RemoteTarget, intent: RemoteDeviceConnectionIntent) =>
      commands.saveConnected(
        target,
        intent,
        intl.formatMessage({ id: "settings.remoteDevices.duplicate" }),
      ),
  };
}
