import { useState, useId, type ReactNode } from "react";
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
import { Card, CardContent } from "@/components/ui/card.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
import { ProviderPrivacyPreview } from "./ProviderPrivacyPreview.js";
import { Label } from "@/components/ui/label.js";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span className="text-ui-caption text-foreground-subtle">{label}</span>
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
  onSave,
}: {
  value?: ProviderExecutionPolicy;
  section: "context" | "privacy";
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
  const toggle = (key: "secrets" | "emails" | "phones" | "wordsWhole" | "wordsAnyCase") => {
    const label = m(key === "wordsWhole" ? "whole" : key === "wordsAnyCase" ? "anyCase" : key);
    return (
      <Row label={label}>
        <Switch
          aria-label={label}
          checked={draft.privacy[key]}
          disabled={disabled}
          onCheckedChange={(v) => privacy({ [key]: v })}
        />
      </Row>
    );
  };
  return (
    <div className="min-w-0 space-y-3" data-testid="provider-policy-editor">
      {section === "context" ? (
        <Card size="sm" className="min-w-0">
          <CardContent className="space-y-3">
            <p className="text-ui-caption text-foreground-subtle">{m("contextHelp")}</p>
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
                  className="w-36 font-mono"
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
            <p className="text-ui-xs text-foreground-subtle">{m("supported")}</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card size="sm" className="min-w-0">
            <CardContent className="space-y-3">
              <p className="text-ui-caption text-foreground-subtle">{m("privacyHelp")}</p>
              {toggle("secrets")}
              {toggle("emails")}
              {toggle("phones")}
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
                    <SelectItem value="block">{m("mediaBlock")}</SelectItem>
                    <SelectItem value="guide">{m("mediaGuide")}</SelectItem>
                  </SelectContent>
                </Select>
              </Row>
              <p className="text-ui-xs text-foreground-subtle">{m("mediaHelp")}</p>
              <p className="text-ui-xs text-foreground-subtle">{m("restoreHelp")}</p>
            </CardContent>
          </Card>
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button size="sm" variant="outline">
                {m("advanced")}
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <Card size="sm" className="min-w-0">
                <CardContent className="grid min-w-0 gap-3 @min-[42rem]:grid-cols-2">
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${id}-words`} className="text-ui-caption">
                      {m("words")}
                    </Label>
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
                    {toggle("wordsWhole")}
                    {toggle("wordsAnyCase")}
                  </div>
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${id}-allow`} className="text-ui-caption">
                      {m("allow")}
                    </Label>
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
                  <div className="min-w-0 space-y-2 @min-[42rem]:col-span-2">
                    <Label htmlFor={`${id}-rules`} className="text-ui-caption">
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
                </CardContent>
              </Card>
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
          className="min-w-0 text-ui-caption text-foreground-subtle"
          role={status === "error" ? "alert" : "status"}
        >
          {status === "error" ? m("error") : status === "saved" ? m("saved") : m("nextBoundary")}
        </p>
      </div>
    </div>
  );
}
