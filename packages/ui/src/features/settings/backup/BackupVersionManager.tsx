import { useState } from "react";
import type {
  BackupKind,
  BackupLocation,
  BackupReference,
  BackupRestoreRequest,
  BackupVersion,
} from "@lcode/services";
import type { useAutomaticBackup } from "@/features/settings/backup/hooks/useAutomaticBackup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Label } from "@/components/ui/label.js";
import { Card, CardContent } from "@/components/ui/card.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog.js";
import { BackupFileImportButton } from "./BackupFileImportButton.js";
import { BackupRestoreConfirmation } from "./BackupRestoreConfirmation.js";
type BackupController = ReturnType<typeof useAutomaticBackup>;
export function BackupVersionManager({
  backup,
  kind,
}: {
  backup: BackupController;
  kind: BackupKind;
}) {
  const { intl, locale } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `settings.backup.${id}` });
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [deletion, setDeletion] = useState<BackupReference[] | null>(null);
  const [restore, setRestore] = useState<BackupVersion | null>(null);
  const [restoreIds, setRestoreIds] = useState<string[]>([]);
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [overwrite, setOverwrite] = useState(false);
  const [destination, setDestination] = useState("");
  const filtered = backup.versions.filter((version) =>
    `${version.label} ${version.sourceId} ${version.createdAt} ${version.items.map((item) => item.label).join(" ")}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  const preview = () => {
    if (!restore) return;
    const request: BackupRestoreRequest = {
      id: restore.id,
      location: restore.location,
      locationRevision: restore.locationRevision,
      mode,
      overwriteConflicts: overwrite,
      ...(kind === "git" ? { destinationPath: destination } : {}),
      ...(restoreIds.length
        ? {
            selection: {
              providerIds: restoreIds.filter((id) =>
                restore.items.some((item) => item.id === id && item.type === "provider"),
              ),
              accountIds: restoreIds.filter((id) =>
                restore.items.some((item) => item.id === id && item.type === "account"),
              ),
            },
          }
        : {}),
    };
    void backup.plan(request).then((result) => {
      if (result) setRestore(null);
    });
  };
  return (
    <Card size="sm" className="min-w-0" data-testid="backup-history">
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-ui-base font-medium">{text("history")}</h3>
          <Select
            value={backup.location}
            onValueChange={(value) => {
              backup.setLocation(value as BackupLocation);
              setSelected([]);
            }}
            disabled={backup.busy}
          >
            <SelectTrigger aria-label={text("location")} className="sm:ml-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["local", "oss", "minio"] as const).map((location) => (
                <SelectItem key={location} value={location}>
                  {location === "local" ? text("local") : location === "oss" ? "OSS" : "MinIO"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={backup.busy}
            onClick={() => void backup.refreshVersions()}
          >
            {text("loadHistory")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={backup.busy}
            onClick={() =>
              void backup.cleanup().then((preview) => {
                if (preview?.versions.length)
                  setDeletion(
                    preview.versions.map((version) => ({
                      id: version.id,
                      location: version.location,
                      locationRevision: version.locationRevision,
                    })),
                  );
              })
            }
          >
            {text("previewCleanup")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={backup.busy || !selected.length}
            onClick={() =>
              setDeletion(
                backup.versions
                  .filter((version) => selected.includes(version.id))
                  .map((version) => ({
                    id: version.id,
                    location: version.location,
                    locationRevision: version.locationRevision,
                  })),
              )
            }
          >
            {text("deleteSelected")}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-0 flex-1 basis-64"
            aria-label={text("searchHistory")}
            placeholder={text("searchHistory")}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <BackupFileImportButton
            label={text("importArchive")}
            accept=".json"
            disabled={backup.busy}
            onFile={(file) => void backup.importArchive(file)}
          />
        </div>
        {!filtered.length ? (
          <p className="text-ui-caption text-foreground-subtle">{text("emptyHistory")}</p>
        ) : (
          <div className="max-h-96 space-y-2 overflow-auto">
            {filtered.map((version) => (
              <div
                key={version.id}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-3"
                data-testid="backup-version"
              >
                <Checkbox
                  aria-label={`${text("selectVersion")} ${version.createdAt}`}
                  checked={selected.includes(version.id)}
                  disabled={backup.busy}
                  onCheckedChange={(checked) =>
                    setSelected((previous) =>
                      checked
                        ? [...previous, version.id]
                        : previous.filter((id) => id !== version.id),
                    )
                  }
                />
                <div className="min-w-0 flex-1 basis-48 sm:basis-0">
                  <p className="break-words text-ui-base">{version.label}</p>
                  <p className="text-ui-caption text-foreground-subtle">
                    {new Intl.DateTimeFormat(locale, {
                      dateStyle: "short",
                      timeStyle: "short",
                    }).format(new Date(version.createdAt))}{" "}
                    · {version.scope === "all" ? text("full") : text("partial")} ·{" "}
                    {version.items.length} · {Math.ceil(version.size / 1024)} KB · v{version.format}
                  </p>
                  <p className="truncate font-mono text-ui-xs text-foreground-subtlest">
                    {version.sourceId}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={backup.busy || version.format === 1}
                  onClick={() =>
                    void backup.download({
                      id: version.id,
                      location: version.location,
                      locationRevision: version.locationRevision,
                    })
                  }
                >
                  {text("download")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={backup.busy}
                  onClick={() => {
                    setRestore(version);
                    setRestoreIds([]);
                    setMode("merge");
                    setOverwrite(false);
                    setDestination("");
                  }}
                >
                  {text("restore")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={backup.busy}
                  onClick={() =>
                    setDeletion([
                      {
                        id: version.id,
                        location: version.location,
                        locationRevision: version.locationRevision,
                      },
                    ])
                  }
                >
                  {text("delete")}
                </Button>
              </div>
            ))}
          </div>
        )}
        <Dialog
          open={Boolean(restore)}
          onOpenChange={(open) => {
            if (!open) setRestore(null);
          }}
        >
          <DialogContent className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0">
            <DialogHeader className="border-b border-border px-4 py-3 pe-14">
              <DialogTitle>{text("restore")}</DialogTitle>
              <DialogDescription>{text("restoreNote")}</DialogDescription>
            </DialogHeader>
            {/* 短视口统一由正文滚动，避免清单截断时预览按钮一起移出视口。 */}
            <DialogBody className="space-y-3 px-4 py-3">
              {kind === "git" ? (
                <Label className="space-y-1 text-ui-caption font-normal">
                  {text("restoreDirectory")}
                  <Input
                    value={destination}
                    onChange={(event) => setDestination(event.target.value)}
                  />
                </Label>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-ui-base">
                    {text("restoreMode")}
                    <Select value={mode} onValueChange={(value) => setMode(value as typeof mode)}>
                      <SelectTrigger aria-label={text("restoreMode")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="merge">{text("merge")}</SelectItem>
                        <SelectItem value="replace">{text("replace")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Label className="flex items-center gap-2 text-ui-base font-normal">
                    <Checkbox
                      checked={overwrite}
                      onCheckedChange={(value) => setOverwrite(Boolean(value))}
                    />
                    {text("overwrite")}
                  </Label>
                  <p className="text-ui-caption">{text("restoreSelectionNote")}</p>
                  <div className="space-y-2">
                    {restore?.items.map((item) => (
                      <Label
                        key={`${item.type}:${item.id}`}
                        className="flex min-w-0 items-start gap-2 text-ui-base"
                      >
                        <Checkbox
                          checked={restoreIds.includes(item.id)}
                          onCheckedChange={(checked) =>
                            setRestoreIds((previous) =>
                              checked
                                ? [...previous, item.id]
                                : previous.filter((id) => id !== item.id),
                            )
                          }
                        />
                        <span className="min-w-0 wrap-anywhere">{item.label}</span>
                      </Label>
                    ))}
                  </div>
                </>
              )}
              {backup.error ? (
                <p role="alert" className="text-ui-caption text-destructive">
                  {backup.error}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter className="flex-row flex-wrap justify-end border-t border-border px-4 py-3">
              <Button size="sm" variant="outline" onClick={() => setRestore(null)}>
                {text("cancel")}
              </Button>
              <Button
                size="sm"
                disabled={backup.busy || (kind === "git" && !destination)}
                onClick={preview}
              >
                {text("previewRestore")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <BackupRestoreConfirmation backup={backup} />
        <Dialog
          open={Boolean(deletion)}
          onOpenChange={(open) => {
            if (!open) setDeletion(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{text("confirmDelete")}</DialogTitle>
              <DialogDescription>
                {intl.formatMessage(
                  { id: "settings.backup.confirmDeleteNote" },
                  { count: deletion?.length ?? 0, location: backup.location },
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={backup.busy} onClick={() => setDeletion(null)}>
                {text("cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={backup.busy}
                onClick={() => {
                  if (deletion)
                    void backup.delete(deletion).then(() => {
                      setDeletion(null);
                      setSelected([]);
                    });
                }}
              >
                {text("confirmDelete")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
