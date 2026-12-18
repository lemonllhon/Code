import { useState, useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  providerExecutionPolicySchema,
  resolveProviderExecutionPolicy,
  type ProviderExecutionPolicy,
  type EffectiveProviderExecutionPolicy,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { Switch } from "@/components/ui/switch.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
import { ProviderOcrEngineCard } from "./ProviderOcrEngineCard.js";
import { ProviderPrivacyPreview } from "./ProviderPrivacyPreview.js";
import { PrivacyWordListActions } from "./PrivacyWordListActions.js";
import { Label } from "@/components/ui/label.js";
import { cn } from "@/shared/lib/utils.js";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-0 last:pb-0">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      <div className="min-w-0 max-w-full">{children}</div>
    </div>
  );
}
const lines = (text: string) => [
  ...new Set(
    text
      .split(/\r?\n/u)
      .map((v) => v.trim())
      .filter(Boolean),
  ),
];

export function ProviderPolicyEditor({
  value,
  section,
  embedded = false,
  onSave,
}: {
  value?: ProviderExecutionPolicy;
  section: "context" | "privacy";
  embedded?: boolean;
  onSave: (value: ProviderExecutionPolicy) => Promise<unknown>;
}) {
  const m = useProviderManagementCopy(),
    id = useId();
  const [draft, setDraft] = useState(() => resolveProviderExecutionPolicy(value));
  const [target, setTarget] = useState(String(draft.context.targetTokens));
  const [words, setWords] = useState(draft.privacy.words.join("\n"));
  const [allow, setAllow] = useState(draft.privacy.allow.join("\n"));
  const [rules, setRules] = useState(draft.privacy.rules.map((v) => v.pattern).join("\n"));
  const [block, setBlock] = useState(draft.privacy.rules.some((v) => v.action === "block"));
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const disabled = status === "saving";
  const context = (patch: Partial<EffectiveProviderExecutionPolicy["context"]>) => {
    setStatus("idle");
    setDraft((v) => ({ ...v, context: { ...v.context, ...patch } }));
  };
  const privacy = (patch: Partial<EffectiveProviderExecutionPolicy["privacy"]>) => {
    setStatus("idle");
    setDraft((v) => ({ ...v, privacy: { ...v.privacy, ...patch } }));
  };
  const readDraft = () =>
    resolveProviderExecutionPolicy(
      providerExecutionPolicySchema.parse({
        ...draft,
        context: { ...draft.context, targetTokens: Number(target) },
        privacy: {
          ...draft.privacy,
          words: lines(words),
          allow: lines(allow),
          rules: lines(rules).map((pattern, index) => ({
            id: `rule-${index + 1}`,
            pattern,
            action: block ? "block" : "mask",
          })),
        },
      }),
    );
  const save = async () => {
    if (disabled) return;
    setStatus("saving");
    try {
      await onSave({ [section]: readDraft()[section] });
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  };
  const toggle = (
    key: "secrets" | "emails" | "phones" | "cnPii" | "wordsWhole" | "wordsAnyCase",
  ) => {
    const label = m(key === "wordsWhole" ? "whole" : key === "wordsAnyCase" ? "anyCase" : key);
    return (
      <Row label={label}>
        <Switch
          aria-label={label}
          checked={Boolean(draft.privacy[key])}
          disabled={disabled}
          onCheckedChange={(v) => privacy({ [key]: v })}
        />
      </Row>
    );
  };
  const boxClass = embedded
    ? "min-w-0 rounded-lg border border-border/75 bg-surface/20 p-3.5"
    : "min-w-0 rounded-xl border border-border/85 bg-card p-4";
  return (
    <div className="min-w-0 space-y-3.5" data-testid="provider-policy-editor">
      {section === "context" ? (
        <div className={cn(boxClass, "space-y-3")}>
          <p className="text-ui-sm text-foreground-subtle">{m("contextHelp")}</p>
          <div className="divide-y divide-border/60 border-t border-border/60 pt-2">
            <Row label={m("mode")}>
              <Select
                value={draft.context.mode}
                disabled={disabled}
                onValueChange={(v) => context({ mode: v as typeof draft.context.mode })}
              >
                <SelectTrigger aria-label={m("mode")} className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["auto", "custom", "capacity"].map((v) => (
                    <SelectItem key={v} value={v}>
                      {m(v)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>
            {draft.context.mode === "custom" ? (
              <Row label={m("target")}>
                <Input
                  aria-label={m("target")}
                  inputMode="numeric"
                  value={target}
                  disabled={disabled}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setStatus("idle");
                  }}
                  className="w-36 font-mono tabular-nums"
                />
              </Row>
            ) : null}
            {(["enabled", "background"] as const).map((key) => (
              <Row key={key} label={m(key === "enabled" ? "automatic" : key)}>
                <Switch
                  aria-label={m(key === "enabled" ? "automatic" : key)}
                  checked={draft.context[key]}
                  disabled={disabled}
                  onCheckedChange={(v) => context({ [key]: v })}
                />
              </Row>
            ))}
            <Row label={m("native")}>
              <Select
                value={draft.context.native}
                disabled={disabled}
                onValueChange={(v) => context({ native: v as "auto" | "generic" })}
              >
                <SelectTrigger aria-label={m("native")} className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{m("nativeAuto")}</SelectItem>
                  <SelectItem value="generic">{m("generic")}</SelectItem>
                </SelectContent>
              </Select>
            </Row>
          </div>
          <p className="border-t border-border/60 pt-2.5 text-ui-xs text-foreground-subtle">
            {m("supported")}
          </p>
        </div>
      ) : (
        <>
          <div className={cn(boxClass, "space-y-3")}>
            <p className="text-ui-sm text-foreground-subtle">{m("privacyHelp")}</p>
            <div className="divide-y divide-border/60 border-t border-border/60 pt-2">
              {toggle("secrets")}
              {toggle("emails")}
              {toggle("phones")}
              {toggle("cnPii")}
              {draft.privacy.cnPii ? (
                <p className="py-2 text-ui-xs text-foreground-subtle">{m("cnPiiHelp")}</p>
              ) : null}
              <Row label={m("media")}>
                <Select
                  value={draft.privacy.media}
                  disabled={disabled}
                  onValueChange={(v) => privacy({ media: v as typeof draft.privacy.media })}
                >
                  <SelectTrigger aria-label={m("media")} className="w-full sm:w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="allow">{m("mediaAllow")}</SelectItem>
                    <SelectItem value="redact">{m("mediaRedact")}</SelectItem>
                    <SelectItem value="block">{m("mediaBlock")}</SelectItem>
                    <SelectItem value="guide">{m("mediaGuide")}</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              {draft.privacy.media === "redact" ? (
                <Row label={m("redactUnreadAction")}>
                  <Select
                    value={draft.privacy.redactUnreadAction ?? "block"}
                    disabled={disabled}
                    onValueChange={(v) =>
                      privacy({
                        redactUnreadAction: v as NonNullable<
                          typeof draft.privacy.redactUnreadAction
                        >,
                      })
                    }
                  >
                    <SelectTrigger aria-label={m("redactUnreadAction")} className="w-full sm:w-52">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="block">{m("redactUnreadBlock")}</SelectItem>
                      <SelectItem value="guide">{m("redactUnreadGuide")}</SelectItem>
                      <SelectItem value="allow">{m("redactUnreadAllow")}</SelectItem>
                    </SelectContent>
                  </Select>
                </Row>
              ) : null}
            </div>
            <div className="space-y-1 border-t border-border/60 pt-2.5 text-ui-xs text-foreground-subtle">
              <p>{m("mediaHelp")}</p>
              <p>{m("restoreHelp")}</p>
            </div>
          </div>
          {!embedded && draft.privacy.media === "redact" ? (
            <ProviderOcrEngineCard
              ocrEngine={draft.privacy.ocrEngine ?? "auto"}
              ocrMirrorUrl={draft.privacy.ocrMirrorUrl ?? ""}
              disabled={disabled}
              onEngineChange={(ocrEngine) => privacy({ ocrEngine })}
              onMirrorChange={(ocrMirrorUrl) => privacy({ ocrMirrorUrl })}
            />
          ) : null}
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button size="sm" variant="outline" className="group">
                {m("advanced")}
                <ChevronDown
                  className="size-3.5 transition-transform group-data-[state=open]:rotate-180"
                  aria-hidden="true"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <div className={cn(boxClass, "grid min-w-0 gap-4 @min-[42rem]:grid-cols-2")}>
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={`${id}-words`} className="text-ui-sm font-medium">
                      {m("words")}
                    </Label>
                    <PrivacyWordListActions
                      filename="lcode-masked-words.txt"
                      value={words}
                      disabled={disabled}
                      onChange={(next) => {
                        setWords(next);
                        setStatus("idle");
                      }}
                    />
                  </div>
                  <Textarea
                    id={`${id}-words`}
                    rows={3}
                    value={words}
                    disabled={disabled}
                    onChange={(e) => {
                      setWords(e.target.value);
                      setStatus("idle");
                    }}
                  />
                  <div className="divide-y divide-border/50">
                    {toggle("wordsWhole")}
                    {toggle("wordsAnyCase")}
                  </div>
                </div>
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={`${id}-allow`} className="text-ui-sm font-medium">
                      {m("allow")}
                    </Label>
                    <PrivacyWordListActions
                      filename="lcode-allow-words.txt"
                      value={allow}
                      disabled={disabled}
                      onChange={(next) => {
                        setAllow(next);
                        setStatus("idle");
                      }}
                    />
                  </div>
                  <Textarea
                    id={`${id}-allow`}
                    rows={3}
                    value={allow}
                    disabled={disabled}
                    onChange={(e) => {
                      setAllow(e.target.value);
                      setStatus("idle");
                    }}
                  />
                </div>
                <div className="min-w-0 space-y-2 border-t border-border/60 pt-3 @min-[42rem]:col-span-2">
                  <Label htmlFor={`${id}-rules`} className="text-ui-sm font-medium">
                    {m("rules")}
                  </Label>
                  <Textarea
                    id={`${id}-rules`}
                    rows={2}
                    value={rules}
                    disabled={disabled}
                    onChange={(e) => {
                      setRules(e.target.value);
                      setStatus("idle");
                    }}
                    className="font-mono"
                  />
                  <p className="text-ui-xs text-foreground-subtle">{m("ruleHelp")}</p>
                  <Row label={m("block")}>
                    <Switch
                      aria-label={m("block")}
                      checked={block}
                      disabled={disabled}
                      onCheckedChange={(v) => {
                        setBlock(v);
                        setStatus("idle");
                      }}
                    />
                  </Row>
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
          <ProviderPrivacyPreview policy={readDraft} />
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={disabled} onClick={() => void save()}>
          {disabled ? m("loading") : m("save")}
        </Button>
        <p
          className={cn(
            "min-w-0 text-ui-xs",
            status === "error"
              ? "text-destructive"
              : status === "saved"
                ? "text-success"
                : "text-foreground-subtle",
          )}
          role={status === "error" ? "alert" : "status"}
        >
          {status === "error" ? m("error") : status === "saved" ? m("saved") : m("nextBoundary")}
        </p>
      </div>
    </div>
  );
}
