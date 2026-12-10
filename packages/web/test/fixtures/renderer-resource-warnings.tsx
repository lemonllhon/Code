import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { IServiceAccessor } from "@lcode/services";
import { appSettingsSchema } from "@lcode/shared";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { usePetDisplaySettings } from "@/features/pet-market/hooks/usePetDisplaySettings.js";
import {
  FileDisplayInline,
  FileDisplayIcon,
  createFileDisplayDom,
  resolveFileDisplayDescriptor,
} from "@/features/file-explorer/model/FileDisplay.js";
import { services as defaults } from "./sidebar-file-tree-service.js";
import { platform as defaultPlatform } from "./git-backup-platform.js";

const listeners = new Set<() => void>();
const reads = { local: 0, remote: 0 };
let version = 0;
let held = false;
let failed = false;
const pending = new Set<() => void>();
function servicesFor(source: "local" | "remote"): IServiceAccessor {
  return {
    ...defaults,
    settingService: {
      ...defaults.settingService,
      get: async () => {
        reads[source]++;
        const result = appSettingsSchema.parse({
          terminalFontFamily: `${source}-${version}`,
          desktopPetDisplayMode: "all",
        });
        if (held) await new Promise<void>((resolve) => pending.add(resolve));
        if (failed) throw new Error("Fixture settings read failed");
        return result;
      },
    },
  };
}
const local = servicesFor("local");
const remote = servicesFor("remote");
const platform = {
  ...defaultPlatform,
  onSettingsChanged: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
Object.assign(globalThis, {
  __resourceWarnings: {
    state: () => ({ listeners: listeners.size, reads: { ...reads }, pending: pending.size }),
    notify: () => {
      version++;
      for (const listener of listeners) listener();
    },
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      for (const resolve of pending) resolve();
      pending.clear();
    },
    fail: (value: boolean) => {
      failed = value;
    },
  },
});

function SettingsProbe({ index }: { index: number }) {
  const { settings, loading, error, refresh } = useSettings(index === 16 ? remote : local);
  return (
    <div data-testid={`settings-${index}`} data-loading={loading} data-error={Boolean(error)}>
      {settings?.terminalFontFamily ?? "pending"}
      {index === 0 ? <button onClick={() => void refresh()}>Refresh settings</button> : null}
    </div>
  );
}
function PetProbe() {
  const { mode } = usePetDisplaySettings();
  return <output data-testid="pet-mode">{mode}</output>;
}
function FileProbe({ path }: { path: string }) {
  const dom = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    dom.current?.replaceChildren(createFileDisplayDom(path));
  }, [path]);
  return (
    <li>
      <FileDisplayInline path={path} />
      <FileDisplayIcon src={resolveFileDisplayDescriptor(path).fileIconSrc} />
      <span ref={dom} />
    </li>
  );
}
function Fixture() {
  const [mounted, setMounted] = useState(true);
  const [file, setFile] = useState("diagram.mmd");
  return (
    <PlatformProvider platform={platform}>
      <ServiceProvider services={local}>
        <main>
          <button onClick={() => setMounted(!mounted)}>Toggle consumers</button>
          <button onClick={() => setFile(file === "diagram.mmd" ? "file.ts" : "diagram.mmd")}>
            Replace file
          </button>
          {mounted ? (
            <>
              {Array.from({ length: 17 }, (_, index) => (
                <SettingsProbe key={index} index={index} />
              ))}
              <PetProbe />
            </>
          ) : null}
          <ul data-testid="file-icons">
            {[
              file,
              "file.source",
              "notes.text",
              ".bash_history",
              ".bashrc",
              ".lcodeignore",
              ".profile",
              ".viminfo",
              ".xauthority",
              ".zshrc",
              ".clean_shutdown",
              ".update_check",
              ".hermes_history",
              "data.db",
              "file.unknown-extension",
              "file.svg",
            ].map((path, index) => (
              <FileProbe key={index} path={path} />
            ))}
          </ul>
        </main>
      </ServiceProvider>
    </PlatformProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
