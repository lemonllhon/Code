import { useEffect, useRef, useState } from "react";
import type { McpSource, LCodeMcpServer } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { McpStdioFields } from "./McpStdioFields.js";
import { McpServerPolicyFields } from "./McpServerPolicyFields.js";
import { McpFormFieldLabel, McpScopeMenu } from "./McpFormPrimitives.js";
import { McpFormSecurityPreview } from "./ExtensionSecurityReport.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { SettingsFormTextarea } from "@/features/settings/shell/SettingsFormTextarea.js";
import { SettingsFormActions } from "@/features/settings/shell/SettingsFormActions.js";
import { ChevronDown, ChevronUpIcon as ChevronUp, Trash2 } from "lucide-react";
import {
  EMPTY_FORM,
  hasValidMcpCredentialReferences,
  hasValidMcpHeadersJson,
  hasValidMcpOAuthJson,
  hasValidMcpStdioFields,
  hasValidMcpVersionProbeTimeout,
  formToJsonDraft,
  jsonDraftToForm,
  serverToForm,
  type FormState,
  type McpEditorMode,
} from "./mcpSettingsShared.js";

export function McpServerForm({
  initial,
  editingId,
  editorMode,
  onEditorModeChange,
  onSave,
  onCancel,
  onDelete,
  scopeKey,
  workspaceTabs,
  onScopeKeyChange,
  saving = false,
  saveDisabled = false,
}: {
  initial?: LCodeMcpServer;
  editingId?: string;
  editorMode: McpEditorMode;
  source?: McpSource;
  scopeKey: string;
  workspaceTabs: WorkspaceTabState[];
  onScopeKeyChange: (scopeKey: string) => void;
  onEditorModeChange: (mode: McpEditorMode) => void;
  onSave: (form: FormState, prevServer?: LCodeMcpServer) => void;
  onCancel: () => void;
  onDelete?: (server: LCodeMcpServer) => void;
  saving?: boolean;
  saveDisabled?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const initialForm: FormState = initial
    ? serverToForm(initial)
    : {
        ...EMPTY_FORM,
        storageLevel: scopeKey === "user" ? "user" : "workspace",
      };
  const [form, setForm] = useState<FormState>(initialForm);
  const [jsonDraft, setJsonDraft] = useState<string>(() => formToJsonDraft(initialForm));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [showEnv, setShowEnv] = useState(false);
  const formRef = useRef(form);
  const jsonDraftRef = useRef(jsonDraft);
  const previousEditorModeRef = useRef(editorMode);

  useEffect(() => {
    formRef.current = form;
    jsonDraftRef.current = jsonDraft;
  }, [form, jsonDraft]);

  useEffect(() => {
    const previousMode = previousEditorModeRef.current;
    if (previousMode === editorMode) {
      return;
    }

    if (editorMode === "json") {
      if (
        !hasValidMcpStdioFields(formRef.current) ||
        !hasValidMcpVersionProbeTimeout(formRef.current)
      ) {
        onEditorModeChange(previousMode);
        return;
      }
      setJsonDraft(formToJsonDraft(formRef.current));
      setJsonError(null);
      previousEditorModeRef.current = editorMode;
      return;
    }

    try {
      const parsedForm = jsonDraftToForm(jsonDraftRef.current, formRef.current);
      setForm(parsedForm);
      setJsonError(null);
      previousEditorModeRef.current = editorMode;
    } catch (error) {
      setJsonError(
        error instanceof Error
          ? error.message
          : intl.formatMessage({ id: "settings.mcp.form.jsonParseError" }),
      );
      onEditorModeChange(previousMode);
    }
  }, [editorMode, intl, onEditorModeChange]);

  function update(patch: Partial<FormState>) {
    // 修复依据：JSON 模式下仅切换 Scope（storageLevel）不能拿旧 form 覆盖用户正在编辑的 jsonDraft。
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function handleSaveClick() {
    if (saving || saveDisabled) return;
    if (editorMode === "json") {
      try {
        const parsedForm = jsonDraftToForm(jsonDraft, form);
        setForm(parsedForm);
        setJsonError(null);

        onSave(parsedForm, initial);
      } catch (error) {
        setJsonError(
          error instanceof Error
            ? error.message
            : intl.formatMessage({ id: "settings.mcp.form.jsonParseError" }),
        );
      }
      return;
    }

    onSave(form, initial);
  }

  const headersJsonValid = hasValidMcpHeadersJson(form);
  const canSave = (() => {
    if (saving || saveDisabled) return false;
    if (editorMode !== "json") {
      return Boolean(
        form.name.trim() &&
        (form.type === "stdio" ? form.command.trim() : form.url.trim()) &&
        hasValidMcpStdioFields(form) &&
        hasValidMcpVersionProbeTimeout(form) &&
        hasValidMcpCredentialReferences(form) &&
        headersJsonValid &&
        hasValidMcpOAuthJson(form),
      );
    }
    if (!jsonDraft.trim()) return false;
    try {
      const parsedForm = jsonDraftToForm(jsonDraft, form);
      return Boolean(
        parsedForm.name.trim() &&
        (parsedForm.type === "stdio" ? parsedForm.command.trim() : parsedForm.url.trim()) &&
        hasValidMcpStdioFields(parsedForm) &&
        hasValidMcpVersionProbeTimeout(parsedForm) &&
        hasValidMcpCredentialReferences(parsedForm) &&
        hasValidMcpHeadersJson(parsedForm) &&
        hasValidMcpOAuthJson(parsedForm),
      );
    } catch {
      return false;
    }
  })();

  // Radix Select 不接受空串 value；用 "auto" 作为哨兵值：表单里空串 = 未设置 = auto
  // （配置文件不落多余字段），用户显式选 auto 时同样写回空串。
  const updateProtocolVersion = (value: string) =>
    update({ protocolVersion: value === "auto" ? "" : value });
  const scopeSelect = (
    <McpScopeMenu
      disabled={!!initial}
      scopeKey={scopeKey}
      workspaceTabs={workspaceTabs}
      onChange={(nextScopeKey) => {
        update({
          storageLevel: nextScopeKey === "user" ? "user" : "workspace",
        });
        onScopeKeyChange(nextScopeKey);
      }}
    />
  );

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-4">
      {editorMode === "json" ? (
        <div className="space-y-3">
          <div className="flex justify-end">{scopeSelect}</div>
          <div className="space-y-1.5">
            <McpFormFieldLabel>
              {intl.formatMessage({ id: "settings.mcp.form.fullConfig" })}
            </McpFormFieldLabel>
            <SettingsFormTextarea
              rows={16}
              className="font-mono text-ui-base"
              placeholder={
                '{\n  "my-mcp-server": {\n    "type": "http",\n    "url": "https://example.com/mcp"\n  }\n}'
              }
              value={jsonDraft}
              onChange={(e) => {
                setJsonDraft(e.target.value);
                if (jsonError) {
                  setJsonError(null);
                }
              }}
            />
            <p className="text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.mcp.form.pasteHintPrefix" })}{" "}
              <code>{`{"server-name": {...}}`}</code>{" "}
              {intl.formatMessage({ id: "settings.mcp.form.pasteHintMiddle" })}{" "}
              <code>{`{"mcpServers": {"server-name": {...}}}`}</code>
              {intl.formatMessage({ id: "settings.mcp.form.pasteHintSuffix" })}
            </p>
            {jsonError && <p className="text-ui-base text-destructive">{jsonError}</p>}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="w-full min-w-0 space-y-1.5 md:w-48">
              <McpFormFieldLabel>
                {intl.formatMessage({ id: "settings.mcp.form.name" })}
              </McpFormFieldLabel>
              <Input
                size="lg"
                placeholder="my-mcp-server"
                value={form.name}
                disabled={!!editingId}
                onChange={(e) => update({ name: e.target.value })}
              />
            </div>
            <div>{scopeSelect}</div>
          </div>

          <div className="space-y-1.5">
            <McpFormFieldLabel>
              {intl.formatMessage({ id: "settings.mcp.form.type" })}
            </McpFormFieldLabel>
            <Select
              value={form.type}
              onValueChange={(v) => update({ type: v as FormState["type"] })}
            >
              <SelectTrigger
                size="lg"
                className="w-48"
                aria-label={intl.formatMessage({ id: "settings.mcp.form.type" })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stdio">
                  {intl.formatMessage({ id: "settings.mcp.form.type.stdio" })}
                </SelectItem>
                <SelectItem value="http">Streamable HTTP</SelectItem>
                <SelectItem value="sse">
                  {intl.formatMessage({ id: "settings.mcp.form.type.sse" })}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <McpServerPolicyFields
            form={form}
            update={update}
            toolNames={initial?.toolNames}
            allowToolGrants={scopeKey === "user"}
          />

          {/*
            sse 形态不渲染该字段：deprecated SSE transport 固定走 legacy 协商，
            该配置对其无效。
          */}
          {form.type !== "sse" && (
            <div className="w-full space-y-1.5 md:w-48">
              <McpFormFieldLabel>
                {intl.formatMessage({ id: "settings.mcp.form.protocolVersion" })}
              </McpFormFieldLabel>
              <Select value={form.protocolVersion || "auto"} onValueChange={updateProtocolVersion}>
                <SelectTrigger size="lg" className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    {intl.formatMessage({ id: "settings.mcp.form.protocolVersion.auto" })}
                  </SelectItem>
                  <SelectItem value="legacy">
                    {intl.formatMessage({ id: "settings.mcp.form.protocolVersion.legacy" })}
                  </SelectItem>
                  {/* 显示名用「v2」，但 value 必须保持协议正式版本号 " "（config/wire 值，不可随文案变）*/}
                  <SelectItem value="2026-07-28">
                    {intl.formatMessage({ id: "settings.mcp.form.protocolVersion.modern" })}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {form.type === "stdio" ? (
            <>
              <div className="space-y-1.5">
                <McpFormFieldLabel>
                  {intl.formatMessage({ id: "settings.mcp.form.command" })}
                </McpFormFieldLabel>
                <Input
                  size="lg"
                  placeholder="npx"
                  value={form.command}
                  onChange={(e) => update({ command: e.target.value })}
                />
              </div>
              <McpStdioFields form={form} update={update} />
            </>
          ) : (
            <div className="space-y-1.5">
              <McpFormFieldLabel>URL</McpFormFieldLabel>
              <Input
                size="lg"
                placeholder="https://mcp.example.com/mcp"
                value={form.url}
                onChange={(e) => update({ url: e.target.value })}
              />
            </div>
          )}

          {form.type !== "stdio" ? (
            <div>
              <button
                type="button"
                className="flex items-center gap-1 text-ui-base text-foreground-subtle hover:text-foreground"
                onClick={() => setShowEnv((v) => !v)}
              >
                {showEnv ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
                {intl.formatMessage({ id: "settings.mcp.form.headersOptional" })}
              </button>
              {showEnv && (
                <div className="mt-2 space-y-1.5">
                  <SettingsFormTextarea
                    rows={4}
                    className="font-mono text-ui-base"
                    placeholder={'{\n  "Authorization": "Bearer your-token"\n}'}
                    value={form.headers}
                    onChange={(e) => update({ headers: e.target.value })}
                  />
                  {!headersJsonValid ? (
                    <p className="text-ui-base text-destructive">
                      {intl.formatMessage({ id: "settings.mcp.form.jsonParseError" })}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {editorMode === "form" ? <McpFormSecurityPreview form={form} /> : null}
      <SettingsFormActions
        leadingAction={
          initial && onDelete ? (
            <Button
              type="button"
              variant="link"
              size="lg"
              className="px-0 text-destructive hover:text-destructive"
              onClick={() => onDelete(initial)}
              disabled={saving}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              {intl.formatMessage({ id: "common.delete" })}
            </Button>
          ) : undefined
        }
      >
        <Button size="lg" disabled={!canSave} onClick={handleSaveClick}>
          {saving
            ? intl.formatMessage({ id: "common.saving" })
            : intl.formatMessage({ id: "common.save" })}
        </Button>
        <Button variant="ghost" size="lg" onClick={onCancel} disabled={saving}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
      </SettingsFormActions>
    </div>
  );
}
