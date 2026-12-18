import { useRef, useState } from "react";
import { Copy, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  formatPrivacyWordListExport,
  mergePrivacyWordListText,
  readPrivacyWordListFile,
} from "./privacyWordListTransfer.js";

export function PrivacyWordListActions({
  filename,
  value,
  disabled,
  onChange,
}: {
  filename: string;
  value: string;
  disabled?: boolean;
  onChange: (nextText: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const inputRef = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState<string>("");
  const msg = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.providerManagement.${key}` }, values);

  const exported = formatPrivacyWordListExport(value);
  const empty = !exported;

  const handleCopy = async () => {
    if (empty) return;
    try {
      await navigator.clipboard.writeText(exported);
      setFeedback(msg("wordListCopied"));
    } catch {
      setFeedback(msg("wordListError"));
    }
  };

  const handleDownload = () => {
    if (empty) return;
    const blob = new Blob([exported], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.rel = "noopener";
      link.click();
      setFeedback(msg("wordListExported"));
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await readPrivacyWordListFile(file);
      const merged = mergePrivacyWordListText(value, text);
      onChange(merged.text);
      setFeedback(
        merged.truncated
          ? msg("wordListImportedTruncated", { added: merged.added, total: merged.total })
          : msg("wordListImported", { added: merged.added }),
      );
    } catch {
      setFeedback(msg("wordListImportError"));
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <input
        ref={inputRef}
        type="file"
        accept=".txt,.csv,text/plain"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => void handleFile(event.target.files?.[0])}
      />
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <Upload className="size-3" aria-hidden="true" />
        {msg("wordListImport")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled || empty}
        onClick={handleDownload}
      >
        <Download className="size-3" aria-hidden="true" />
        {msg("wordListExport")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={disabled || empty}
        onClick={() => void handleCopy()}
      >
        <Copy className="size-3" aria-hidden="true" />
        {msg("wordListCopy")}
      </Button>
      {feedback ? (
        <span role="status" className="min-w-0 text-ui-xs text-foreground-subtle">
          {feedback}
        </span>
      ) : null}
    </div>
  );
}
