import { useState } from "react";
import type { WorktreeAttachRequest, WorktreeCreateRequest } from "@lcode/shared";
import { useWorktreeCreation } from "@/features/worktree/hooks/useWorktreeCreation.js";
import { useProjectExecutionPolicy } from "@/features/settings/worktree-git/hooks/useProjectExecutionPolicy.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { TextSuggestions } from "@/components/ui/text-suggestions.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { WorktreePreparationCard } from "./WorktreePreparationCard.js";
import { WorktreeRecoveryActions } from "./WorktreeRecoveryActions.js";

export function WorktreeCreationPanel({
  workspacePath,
  workspaceIdentity,
  onDone,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  onDone?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `worktree.flex.${key}` });
  const creation = useWorktreeCreation(workspacePath, workspaceIdentity);
  const project = useProjectExecutionPolicy(workspacePath, workspaceIdentity);
  const [suggestion] = useState(() => `worktree-${crypto.randomUUID().slice(0, 8)}`);
  const [kind, setKind] = useState("create");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState(`lcode/task-${suggestion}`);
  const [base, setBase] = useState("HEAD");
  const [root, setRoot] = useState("");
  const [directory, setDirectory] = useState(suggestion);
  const [path, setPath] = useState("");
  const [setup, setSetup] = useState("auto");
  const [commands, setCommands] = useState("");
  const [ignored, setIgnored] = useState("");
  const [copy, setCopy] = useState(false);
  const [environmentOverride, setEnvironmentOverride] = useState<"local" | "managed">();
  // 设置首读完成前不能把默认值写成本机；用户可显式决定这一次创建的策略。
  const environmentPolicy =
    setup === "none"
      ? "local"
      : (environmentOverride ?? (project.settings ? project.policy.environmentPolicy : undefined));
  const [preview, setPreview] = useState<WorktreeCreateRequest | WorktreeAttachRequest>();
  const frozen = Boolean(creation.request);
  const locked = frozen || Boolean(preview);
  const lines = (value: string) =>
    value
      .split(/\r?\n/)
      .map((v) => v.trim())
      .filter(Boolean);
  const field = (label: string, testId: string, value: string, update: (value: string) => void) => (
    <label className="block min-w-0 space-y-1 text-ui-sm">
      <span>{text(label)}</span>
      <Input data-testid={testId} value={value} onChange={(event) => update(event.target.value)} />
    </label>
  );
  if (creation.result?.status === "ready")
    return (
      <div className="space-y-3" data-testid="worktree-create-success" role="status">
        <p>{text("created")}</p>
        <p className="break-all font-mono text-ui-sm">
          {creation.result.branch}
          <br />
          {creation.result.checkoutPath}
        </p>
        {onDone ? <Button onClick={onDone}>{text("done")}</Button> : null}
      </div>
    );
  return (
    <div className="min-w-0 space-y-3 text-ui-sm" data-testid="worktree-creation-panel">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (kind !== "attach" && !environmentPolicy) return;
          const scope = {
            workspacePath,
            workspaceIdentity,
            requestId: crypto.randomUUID(),
            ...(name.trim() ? { displayName: name.trim() } : {}),
          };
          setPreview(
            kind === "attach"
              ? { ...scope, checkoutPath: path.trim() }
              : {
                  ...scope,
                  environmentPolicy,
                  baseRef: copy ? "HEAD" : base.trim() || "HEAD",
                  branchName: branch.trim(),
                  rootDirectory: root.trim() || creation.options?.defaultRoot,
                  directoryName: directory.trim(),
                  copyWorkingChanges: copy,
                  ...(setup === "auto"
                    ? {}
                    : { setupCommands: setup === "none" ? [] : lines(commands) }),
                  ...(setup === "custom" ? { copyIgnoredPaths: lines(ignored) } : {}),
                },
          );
        }}
      >
        <fieldset disabled={locked} className="min-w-0 space-y-3">
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger data-testid="worktree-create-kind" aria-label={text("kind")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="create">{text("create")}</SelectItem>
              <SelectItem value="attach">{text("attach")}</SelectItem>
            </SelectContent>
          </Select>
          {field("name", "worktree-create-name", name, setName)}
          {kind === "attach" ? (
            <>
              <p>{text("externalHint")}</p>
              <div className="space-y-1">
                <p>{text("externalPath")}</p>
                <TextSuggestions
                  label={text("externalPath")}
                  testId="worktree-attach-path"
                  value={path}
                  onChange={setPath}
                  disabled={locked}
                  buttonLabel={text("choosePath")}
                  searchLabel={text("searchOptions")}
                  emptyLabel={text("emptyOptions")}
                  groups={[
                    {
                      options: (creation.options?.externalWorktrees ?? []).map((tree) => ({
                        value: tree.path,
                        label: tree.branch,
                        description: tree.path,
                      })),
                    },
                  ]}
                />
              </div>
            </>
          ) : (
            <>
              <label className="block space-y-1">
                <span>{text("environment")}</span>
                <Select
                  value={environmentPolicy ?? ""}
                  disabled={setup === "none"}
                  onValueChange={(value) => setEnvironmentOverride(value as "local" | "managed")}
                >
                  <SelectTrigger aria-label={text("environment")}>
                    <SelectValue
                      placeholder={intl.formatMessage({
                        id: project.loading ? "common.loading" : "worktree.flex.environment",
                      })}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="local">{text("environment.local")}</SelectItem>
                    <SelectItem value="managed">{text("environment.managed")}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              {!environmentPolicy && project.error != null ? (
                <p role="alert" className="text-ui-sm text-destructive">
                  {getErrorMessage(project.error)}{" "}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => void project.refresh()}
                  >
                    {intl.formatMessage({ id: "common.retry" })}
                  </Button>
                </p>
              ) : null}
              <div className="space-y-1">
                <p>{text("base")}</p>
                <TextSuggestions
                  label={text("base")}
                  testId="worktree-create-base"
                  value={base}
                  onChange={setBase}
                  disabled={locked}
                  buttonLabel={text("chooseBase")}
                  searchLabel={text("searchOptions")}
                  emptyLabel={text("emptyOptions")}
                  groups={[
                    {
                      options: (creation.options?.refs ?? []).map((ref) => ({
                        value: ref.ref,
                        label: ref.label,
                        description: ref.ref !== ref.label ? ref.ref : undefined,
                      })),
                    },
                  ]}
                />
              </div>
              {field("branch", "worktree-create-branch", branch, setBranch)}
              <Disclosure label={text("advanced")}>
                <div className="mt-2 space-y-3">
                  {field("root", "worktree-create-root", root, setRoot)}
                  <p className="break-all text-foreground-subtle">
                    {creation.options?.defaultRoot}
                  </p>
                  {field("directory", "worktree-create-directory", directory, setDirectory)}
                </div>
              </Disclosure>
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={copy}
                  onCheckedChange={(value) => {
                    setCopy(value === true);
                    if (value) setBase("HEAD");
                  }}
                />
                <span>{text("copyWorking")}</span>
              </label>
              <Select value={setup} onValueChange={setSetup}>
                <SelectTrigger data-testid="worktree-setup-mode" aria-label={text("setup")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["auto", "none", "custom"].map((value) => (
                    <SelectItem key={value} value={value}>
                      {text(`setup.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {setup === "custom" ? (
                <>
                  <label className="block space-y-1">
                    <span>{text("commands")}</span>
                    <Textarea value={commands} onChange={(e) => setCommands(e.target.value)} />
                  </label>
                  <label className="block space-y-1">
                    <span>{text("ignored")}</span>
                    <Textarea value={ignored} onChange={(e) => setIgnored(e.target.value)} />
                  </label>
                </>
              ) : null}
            </>
          )}
        </fieldset>
        {!preview && !frozen ? (
          <Button
            type="submit"
            data-testid="worktree-create-submit"
            disabled={
              !creation.options ||
              (kind === "attach"
                ? !path.trim()
                : !environmentPolicy || !branch.trim() || !directory.trim())
            }
          >
            {text("preview")}
          </Button>
        ) : null}
      </form>
      {preview ? (
        <section
          className="space-y-2 rounded-xl border border-border p-3"
          data-testid="worktree-create-preview"
        >
          <p className="font-medium">{text("preview")}</p>
          {"checkoutPath" in preview ? (
            <p className="break-all">{preview.checkoutPath}</p>
          ) : (
            <>
              <p className="break-all">
                {text("base")}: {preview.baseRef}
              </p>
              <p className="break-all">
                {text("branch")}: {preview.branchName}
              </p>
              <p className="break-all">
                {text("root")}: {preview.rootDirectory}
                <br />
                {text("directory")}: {preview.directoryName}
              </p>
              <p>
                {text("environment")}: {text(`environment.${preview.environmentPolicy}`)}
              </p>
              <p>
                {text("setup")}: {text(`setup.${setup}`)}
              </p>
              {preview.setupCommands?.length ? (
                <pre className="whitespace-pre-wrap break-all">
                  {preview.setupCommands.join("\n")}
                </pre>
              ) : null}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              data-testid="worktree-create-confirm"
              disabled={creation.pending}
              onClick={() => void creation.submit(creation.request ?? preview, frozen)}
            >
              {text(frozen ? "retry" : "confirm")}
            </Button>
            {!frozen ? (
              <Button variant="ghost" onClick={() => setPreview(undefined)}>
                {text("edit")}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
      {creation.request && !("checkoutPath" in creation.request) ? (
        <>
          <WorktreePreparationCard
            binding={creation.progress.binding}
            pending={creation.pending}
            error={creation.error}
            onCancel={creation.progress.binding ? () => void creation.cancel() : undefined}
          />
          {creation.progress.binding?.recovery ? (
            <WorktreeRecoveryActions
              binding={creation.progress.binding}
              onChanged={creation.progress.refresh}
            />
          ) : null}
        </>
      ) : null}
      {creation.error ? (
        <p role="alert" className="break-words text-destructive">
          {creation.error}
        </p>
      ) : null}
      {!creation.options ? (
        <Button variant="ghost" onClick={() => void creation.refresh()}>
          {text("reload")}
        </Button>
      ) : null}
    </div>
  );
}
