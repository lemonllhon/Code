import { useState } from "react";
import { previewPrivacyText, type EffectiveProviderExecutionPolicy } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible.js";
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
    <Collapsible className="space-y-2">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm">
          {m("privacyPreview")}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2">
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
          <p role="alert" className="text-ui-caption text-destructive">
            {m("error")}
          </p>
        ) : (
          <Textarea aria-label={m("previewResult")} rows={2} readOnly value={output} />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
