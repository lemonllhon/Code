import { useEffect, useState, useRef } from "react";
import { PawPrint, Search, RefreshCw } from "lucide-react";
import type { PetMarketItem, PetMarketPage } from "@lcode/shared";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { usePetMarket, usePetImage } from "@/hooks/usePetMarket.js";
import { PetSprite, PetSpriteFrame } from "./PetSprite.js";
import { PetActionPreviewGrid } from "./PetActionPreviewGrid.js";

function PetPreview({
  pet,
  installed,
  openSource,
}: {
  pet: PetMarketItem;
  installed: boolean;
  openSource: (pet: PetMarketItem) => unknown;
}) {
  const { intl } = useLCodeIntl();
  const { media, failed } = usePetImage(pet.id, installed);
  const metadata = media?.image.item ?? pet;
  return (
    <>
      <PetSpriteFrame id={pet.id} media={media} failed={failed} size={128} animated />
      {media ? <PetActionPreviewGrid id={pet.id} media={media} /> : null}
      {failed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {intl.formatMessage({ id: "petMarket.previewFailed" })}
        </p>
      ) : null}
      <p className="text-ui-sm text-foreground-subtle">
        {pet.id.startsWith("petdex:")
          ? "Petdex"
          : pet.id.startsWith("codex:")
            ? intl.formatMessage({ id: "petMarket.localCodex" })
            : "Codex Pets"}{" "}
        · v{media?.image.version ?? pet.version}
      </p>
      {metadata.description ? (
        <p className="text-ui-sm text-foreground-subtle">{metadata.description}</p>
      ) : null}
      <p className="text-ui-sm text-foreground-subtle">
        {metadata.license || intl.formatMessage({ id: "petMarket.licenseUnknown" })}
      </p>
      {pet.sourceUrl ? (
        <Button size="sm" variant="outline" onClick={() => void openSource(pet)}>
          {intl.formatMessage({ id: "petMarket.source" })}
        </Button>
      ) : null}
    </>
  );
}

export function PetMarketDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `petMarket.${key}` });
  const market = usePetMarket();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<PetMarketPage>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<PetMarketItem>();
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (!open || !market.supported) return;
    let disposed = false;
    setLoading(true);
    setFailed(false);
    const refresh = lastRefresh.current !== revision;
    lastRefresh.current = revision;
    void market
      .search({ query, page, refresh })
      .then((value) => {
        if (!disposed) setCatalog(value);
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [open, query, page, revision, market.search, market.supported]);
  const installed = new Set(market.library.items.map((pet) => pet.id));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="pet-market-dialog"
        className="flex max-h-[85vh] w-[56rem] min-w-0 flex-col gap-3 overflow-y-auto p-4"
      >
        <DialogTitle>{text("title")}</DialogTitle>
        <DialogDescription>{text("description")}</DialogDescription>
        {!market.supported ? (
          <p role="status" className="text-ui-sm text-foreground-subtle">
            {text("unsupported")}
          </p>
        ) : (
          <>
            <section className="space-y-2" aria-label={text("installed")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-ui-base font-medium">{text("installed")}</h2>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={market.busy || !market.library.activeId}
                  onClick={() => void market.execute({ action: "select", id: null })}
                >
                  {text("disable")}
                </Button>
              </div>
              {market.library.items.length === 0 ? (
                <p data-testid="pet-library-empty" className="text-ui-sm text-foreground-subtle">
                  {text("empty")}
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {market.library.items.map((pet) => (
                    <div
                      key={pet.id}
                      data-testid={`pet-installed-${pet.id}`}
                      className="flex items-center gap-2 rounded-lg border border-border p-2"
                    >
                      <PetSprite id={pet.id} installed size={44} />
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => setSelected(pet)}
                          aria-label={`${text("preview")} ${pet.name}`}
                          className="max-w-36 truncate rounded-sm text-ui-sm focus-visible:outline-2 focus-visible:outline-brand"
                        >
                          {pet.name}
                        </button>
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant={market.library.activeId === pet.id ? "outline" : "ghost"}
                            disabled={market.busy || market.library.activeId === pet.id}
                            data-testid={`pet-use-${pet.id}`}
                            onClick={() => void market.execute({ action: "select", id: pet.id })}
                          >
                            {text(market.library.activeId === pet.id ? "active" : "use")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={market.busy}
                            data-testid={`pet-remove-${pet.id}`}
                            onClick={() => void market.execute({ action: "remove", id: pet.id })}
                          >
                            {text("remove")}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
            {market.error ? (
              <div role="alert" className="flex items-center gap-2 text-ui-sm text-destructive">
                {text("operationFailed")}
                <Button size="sm" variant="ghost" onClick={() => void market.refresh()}>
                  {text("retry")}
                </Button>
              </div>
            ) : null}
            {market.busy ? (
              <p role="status" className="text-ui-sm text-foreground-subtle">
                {text("busy")}
              </p>
            ) : null}
            <form
              className="flex min-w-0 gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                setQuery(draft);
                setPage(1);
              }}
            >
              <Input
                aria-label={text("search")}
                data-testid="pet-market-search"
                placeholder={text("search")}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              <Button size="icon-sm" type="submit" aria-label={text("search")}>
                <Search />
              </Button>
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                aria-label={text("refresh")}
                onClick={() => setRevision((value) => value + 1)}
              >
                <RefreshCw />
              </Button>
            </form>
            {loading ? (
              <p role="status" className="text-ui-sm text-foreground-subtle">
                {text("loading")}
              </p>
            ) : failed ? (
              <div role="alert" className="flex items-center gap-2 text-ui-sm text-destructive">
                {text("loadFailed")}
                <Button size="sm" variant="ghost" onClick={() => setRevision((value) => value + 1)}>
                  {text("retry")}
                </Button>
              </div>
            ) : (
              <>
                <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {catalog?.items.map((pet) => (
                    <article
                      key={pet.id}
                      data-testid={`pet-market-${pet.id}`}
                      className="flex min-w-0 flex-col items-center gap-2 rounded-lg border border-border bg-surface p-3"
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-col items-center gap-1 rounded-md focus-visible:outline-2 focus-visible:outline-brand"
                        onClick={() => setSelected(pet)}
                        aria-label={`${text("preview")} ${pet.name}`}
                      >
                        <PetSprite id={pet.id} />
                        <span className="max-w-full truncate text-ui-base font-medium">
                          {pet.name}
                        </span>
                      </button>
                      <p className="w-full truncate text-center text-ui-xs text-foreground-subtle">
                        {pet.author || text("unknownAuthor")}
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        disabled={market.busy || installed.has(pet.id)}
                        data-testid={`pet-install-${pet.id}`}
                        onClick={() => void market.execute({ action: "install", id: pet.id })}
                      >
                        {text(installed.has(pet.id) ? "downloaded" : "download")}
                      </Button>
                    </article>
                  ))}
                </div>
                {catalog?.total === 0 ? (
                  <p className="text-ui-sm text-foreground-subtle">{text("noResults")}</p>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={page <= 1}
                    onClick={() => setPage((value) => value - 1)}
                  >
                    {text("previous")}
                  </Button>
                  <p className="text-ui-sm text-foreground-subtle">
                    {page} / {Math.max(1, Math.ceil((catalog?.total ?? 0) / 12))}
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={page * 12 >= (catalog?.total ?? 0)}
                    onClick={() => setPage((value) => value + 1)}
                  >
                    {text("next")}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
        <p className="text-ui-xs text-foreground-subtlest">{text("licenseNotice")}</p>
        <Dialog
          open={Boolean(selected)}
          onOpenChange={(value) => {
            if (!value) setSelected(undefined);
          }}
        >
          <DialogContent
            data-testid="pet-market-preview"
            className="flex w-[28rem] min-w-0 flex-col items-start gap-3 p-4"
          >
            <DialogTitle>{selected?.name}</DialogTitle>
            <DialogDescription>{selected?.author || text("unknownAuthor")}</DialogDescription>
            {selected ? (
              <PetPreview
                pet={selected}
                installed={installed.has(selected.id)}
                openSource={market.openSource}
              />
            ) : null}
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}

export function PetMarketLauncher({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({ id: "petMarket.title" });
  return (
    <>
      <Button
        size={compact ? "icon-sm" : "sm"}
        variant="ghost"
        data-testid="pet-market-open"
        aria-label={label}
        title={label}
        onClick={() => setOpen(true)}
      >
        <PawPrint className="size-4" />
        {compact ? null : label}
      </Button>
      {open ? <PetMarketDialog open onOpenChange={setOpen} /> : null}
    </>
  );
}
