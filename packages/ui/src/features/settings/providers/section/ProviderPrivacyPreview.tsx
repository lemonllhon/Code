import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { previewPrivacyText, type EffectiveProviderExecutionPolicy } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

export function ProviderPrivacyPreview({
  policy,
}: {
  policy: () => EffectiveProviderExecutionPolicy;
}) {
  const m = useProviderManagementCopy();
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState(false);
  return (
    <Collapsible className="space-y-2.5">
      <CollapsibleTrigger asChild>
        <Button variant="outline" size="sm" className="group">
          {m("privacyPreview")}
          <ChevronDown
            className="size-3.5 transition-transform group-data-[state=open]:rotate-180"
            aria-hidden="true"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2.5 rounded-lg border border-border/75 bg-surface/20 p-3.5">
        <Textarea
          aria-label={m("previewInput")}
          placeholder={m("previewInput")}
          rows={2}
          maxLength={100000}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            try {
              setOutput(previewPrivacyText(input, policy().privacy));
              setError(false);
            } catch {
              setError(true);
              setOutput("");
            }
          }}
        >
          {m("preview")}
        </Button>
        {error ? (
          <SettingsNotice tone="destructive" surface="inset">
            {m("error")}
          </SettingsNotice>
        ) : (
          <Textarea aria-label={m("previewResult")} rows={2} readOnly value={output} />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
