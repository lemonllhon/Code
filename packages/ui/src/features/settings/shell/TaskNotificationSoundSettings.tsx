import { useId, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Upload,
  VolumeX,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import {
  BUILTIN_SOUNDS,
  DEFAULT_SOUNDS,
  SOUND_EVENTS,
  type SoundId,
  useTaskNotificationSounds,
} from "@/features/conversation/hooks/useTaskNotificationSounds.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsRow } from "./SettingsPageParts.js";

export function TaskNotificationSoundSettings({
  notificationEnabled,
  notificationSoundEnabled,
  setNotificationSoundEnabled,
}: {
  notificationEnabled: boolean;
  notificationSoundEnabled: boolean;
  setNotificationSoundEnabled: (enabled: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const Chevron = expanded ? ChevronUp : ChevronDown;
  const label = intl.formatMessage({ id: "settings.notificationSound" });
  return (
    <SettingsRow
      label={label}
      description={intl.formatMessage({ id: "settings.notificationSoundDescription" })}
      control={
        <>
          <Button
            type="button"
            variant="outline"
            className="mr-2 rounded-lg"
            aria-label={intl.formatMessage({ id: "settings.sounds.toggle" })}
            aria-expanded={expanded}
            aria-controls={expanded ? panelId : undefined}
            onClick={() => setExpanded((open) => !open)}
          >
            {intl.formatMessage({ id: "settings.sounds.configure" })}
            <Chevron aria-hidden="true" />
          </Button>
          <Switch
            aria-label={label}
            checked={notificationSoundEnabled}
            disabled={!notificationEnabled}
            onCheckedChange={setNotificationSoundEnabled}
          />
        </>
      }
      detail={
        expanded ? (
          <SoundPanel id={panelId} muted={!notificationEnabled || !notificationSoundEnabled} />
        ) : null
      }
    />
  );
}

function SoundPanel({ id, muted }: { id: string; muted: boolean }) {
  const { intl } = useLCodeIntl();
  const t = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.sounds.${key}` }, values);
  const input = useRef<HTMLInputElement>(null);
  const confirm = useConfirmDialog();
  const sounds = useTaskNotificationSounds();
  const { imports, choices, playing, loading, busy, error } = sounds;
  const [importedId, setImportedId] = useState<SoundId | null>(null);
  const imported = imports.find((entry) => entry.id === importedId);
  const isDefault = SOUND_EVENTS.every((event) => choices[event] === DEFAULT_SOUNDS[event]);
  const builtin = BUILTIN_SOUNDS.map((value) => ({ id: value, name: t(`tone.${value}`) }));
  const options = [...builtin, ...imports, { id: "silent" as const, name: t("tone.silent") }];

  async function removeSound(soundId: SoundId, name: string) {
    sounds.stop();
    const confirmed = await confirm({
      title: t("deleteTitle"),
      description: (
        <span className="[overflow-wrap:anywhere]">{t("deleteDescription", { name })}</span>
      ),
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      confirmVariant: "destructive",
      showKeyboardHints: false,
    });
    if (confirmed) await sounds.remove(soundId);
  }

  function previewButton(soundId: SoundId, name: string) {
    const silent = soundId === "silent";
    const active = playing === soundId;
    const Icon = silent ? VolumeX : active ? Square : Play;
    const label = t(active ? "stop" : "preview", { name });
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        className="pointer-coarse:size-9"
        aria-label={label}
        title={silent ? t("tone.silent") : label}
        disabled={silent || (busy && !active)}
        onClick={() => void sounds.preview(soundId)}
      >
        <Icon aria-hidden="true" className="size-4" />
      </Button>
    );
  }

  if (loading) {
    return (
      <div id={id} role="status" className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "common.loading" })}
      </div>
    );
  }
  return (
    <div
      id={id}
      data-testid="notification-sound-settings"
      aria-busy={busy}
      className="@container/sounds min-w-0 space-y-3 border-t border-border/70 pt-3"
    >
      {muted ? (
        <p className="flex items-start gap-2 text-ui-sm text-foreground-subtle">
          <VolumeX className="size-4 shrink-0" aria-hidden="true" />
          {t("muted")}
        </p>
      ) : null}
      <div className="grid min-w-0 gap-2">
        {SOUND_EVENTS.map((event) => {
          const eventLabel = t(`event.${event}`);
          const selected = choices[event];
          return (
            <div
              key={event}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 @md/sounds:grid-cols-[minmax(0,1fr)_auto_280px]"
            >
              <span className="text-ui-base text-foreground">{eventLabel}</span>
              {previewButton(selected, eventLabel)}
              <Select
                value={selected}
                disabled={busy}
                onValueChange={(value) => {
                  const option = options.find((entry) => entry.id === value);
                  if (!option) return;
                  setImportedId(null);
                  sounds.stop();
                  void sounds.choose(event, option.id);
                }}
              >
                <SelectTrigger
                  size="lg"
                  className="col-span-2 w-full pointer-coarse:min-h-9 @md/sounds:col-span-1"
                  data-testid={`notification-sound-${event}`}
                  aria-label={eventLabel}
                  title={options.find((option) => option.id === selected)?.name}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="start" sideOffset={4} collisionPadding={8}>
                  <SelectItem value="silent">{t("tone.silent")}</SelectItem>
                  <SelectSeparator />
                  {builtin.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.name}
                    </SelectItem>
                  ))}
                  {imports.length ? (
                    <SelectGroup>
                      <SelectLabel>{t("library")}</SelectLabel>
                      {imports.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {entry.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ) : null}
                </SelectContent>
              </Select>
            </div>
          );
        })}
      </div>
      <div className="space-y-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Input
            ref={input}
            type="file"
            className="hidden"
            tabIndex={-1}
            aria-label={t("import")}
            disabled={busy}
            accept=".mp3,.wav,.ogg,.m4a,.aac,.flac,audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/aac,audio/flac"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              sounds.stop();
              setImportedId(await sounds.importSound(file));
            }}
          />
          <Button
            type="button"
            size="lg"
            variant="outline"
            className="max-w-full whitespace-normal"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <Upload aria-hidden="true" />
            {t("import")}
          </Button>
          <Button
            type="button"
            size="lg"
            variant="ghost"
            className="max-w-full whitespace-normal"
            disabled={busy || isDefault}
            onClick={() => {
              setImportedId(null);
              sounds.stop();
              void sounds.reset();
            }}
          >
            <RotateCcw aria-hidden="true" />
            {t("reset")}
          </Button>
        </div>
        <p className="text-ui-sm leading-5 text-foreground-subtle">{t("formats")}</p>
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-ui-sm text-destructive"
          >
            {t(`error.${error}`)}
            {error === "storage" ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void sounds.reload()}
              >
                {intl.formatMessage({ id: "common.retry" })}
              </Button>
            ) : null}
          </div>
        ) : imported ? (
          <p role="status" className="text-ui-sm text-success">
            {t("available", { name: imported.name })}
          </p>
        ) : null}
      </div>
      {imports.length ? (
        <section className="min-w-0 space-y-1">
          <h4 className="text-ui-caption font-medium text-foreground-subtle">{t("library")}</h4>
          {imports.map((entry) => (
            <div key={entry.id} className="flex min-w-0 items-center gap-1">
              <div className="min-w-0 flex-1">
                <div className="text-ui-base [overflow-wrap:anywhere]">{entry.name}</div>
                <div className="text-ui-sm tabular-nums text-foreground-subtle">
                  {t("duration", { seconds: entry.duration.toFixed(1) })}
                </div>
              </div>
              {previewButton(entry.id, entry.name)}
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                className="text-destructive hover:text-destructive pointer-coarse:size-9"
                aria-label={t("delete", { name: entry.name })}
                title={t("delete", { name: entry.name })}
                disabled={busy}
                onClick={() => void removeSound(entry.id, entry.name)}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </Button>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
