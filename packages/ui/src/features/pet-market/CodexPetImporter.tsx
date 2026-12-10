import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import type { PetMarketItem } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { usePetMarket } from "@/features/pet-market/hooks/usePetMarket.js";

export function CodexPetImporter() {
  const { intl } = useLCodeIntl();
  const market = usePetMarket();
  const [open, setOpen] = useState(false),
    [rows, setRows] = useState<PetMarketItem[]>(),
    [failed, setFailed] = useState(false);
  const text = (key: string) => intl.formatMessage({ id: `petMarket.${key}` });
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    setRows(undefined);
    setFailed(false);
    void market
      .listCodexPets()
      .then((items) => {
        if (!disposed) setRows(items);
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [open, market.listCodexPets]);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        data-testid="codex-pets-open"
        disabled={!market.canImportCodex}
        onClick={() => setOpen(true)}
        className="gap-1"
      >
        <Download className="size-4" />
        {text("importCodex")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          data-testid="codex-pets-dialog"
          className="flex w-[32rem] flex-col gap-3 overflow-hidden"
        >
          <DialogTitle>{text("importCodex")}</DialogTitle>
          <DialogDescription>{text("importDescription")}</DialogDescription>
          <DialogBody className="space-y-2">
            {failed ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {text("importFailed")}
              </p>
            ) : !rows ? (
              <p role="status">{text("importLoading")}</p>
            ) : rows.length === 0 ? (
              <p className="text-ui-sm text-foreground-subtle">{text("importEmpty")}</p>
            ) : (
              rows.map((pet) => {
                const installed = market.library.items.some((item) => item.id === pet.id);
                return (
                  <div
                    key={pet.id}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border p-2"
                  >
                    <span className="min-w-0 truncate text-ui-sm">{pet.name}</span>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid={`codex-import-${pet.id}`}
                        disabled={installed || market.busy}
                        onClick={() => void market.execute({ action: "install", id: pet.id })}
                      >
                        {text(installed ? "imported" : "import")}
                      </Button>
                      {installed ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={market.busy || market.library.activeId === pet.id}
                          onClick={() => void market.execute({ action: "select", id: pet.id })}
                        >
                          {text(market.library.activeId === pet.id ? "active" : "use")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
            {market.error ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {text("operationFailed")}
              </p>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
