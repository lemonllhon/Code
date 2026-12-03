import assert from "node:assert/strict";
import test from "node:test";
import { createGitToolEntry } from "../handlers/git.js";
import { prepareInitialToolExecutionInput } from "../input-normalization.js";
import {
  validateInitialModelToolInput,
  getInitialInputValidationModelContent,
} from "./validation.js";
import type { ToolEntry } from "../types.js";

function feedback(input: unknown, entry: ToolEntry = createGitToolEntry()) {
  const prepared = prepareInitialToolExecutionInput({ entry, input });
  const error = validateInitialModelToolInput(
    prepared.input,
    entry,
    prepared.runtimeValidationIssues,
  );
  assert.ok(error, "the invalid input is still rejected");
  return getInitialInputValidationModelContent(error)!;
}

for (const runtime of [true, false]) {
  test(`Git inspect missing URL reports only its active action fields (runtime=${runtime})`, () => {
    const entry = createGitToolEntry();
    if (!runtime) entry.runtimeInputSchema = undefined;
    const schema = JSON.stringify(entry.inputSchema);
    assert.equal(
      feedback({ action: "inspect", cwd: "/fixture" }, entry),
      "<tool_use_error>InputValidationError: Git failed due to the following issue:\nThe required parameter `url` is missing</tool_use_error>",
    );
    assert.equal(JSON.stringify(entry.inputSchema), schema);
    assert.equal(
      validateInitialModelToolInput(
        { action: "inspect", cwd: "/fixture", url: "https://example.invalid/repo.git" },
        entry,
      ),
      undefined,
    );
  });
}

test("Git bind lists all required fields without foreign fetch/inspect branch errors", () => {
  const message = feedback({ action: "bind" });
  for (const key of ["url", "username", "expectedRevision"])
    assert.ok(message.includes(`The required parameter \`${key}\` is missing`));
  assert.doesNotMatch(message, /invalid_union|expected.*inspect|fetch|timeout/);
});

test("selected branch preserves type and extra-key errors without echoing values", () => {
  const message = feedback({ action: "inspect", url: 7, secret: "do-not-echo-this-value" });
  assert.match(message, /`url` type is expected as `string`.*`number`/);
  assert.match(message, /unexpected parameter `secret`/i);
  assert.doesNotMatch(message, /invalid_union|do-not-echo-this-value|expectedRevision/);
});

test("missing and unknown discriminators keep the original complete union rejection and direct local Git actions to Bash", () => {
  for (const input of [{}, { action: "status" }, { action: "checkout" }, { action: 42 }]) {
    const message = feedback(input);
    assert.match(message, /invalid_union/);
    assert.match(message, /use the Bash tool instead/i);
    assert.doesNotMatch(message, /"checkout"|"status"/);
  }
});

test("overlapping tags and non-discriminated unions never select a convenient branch", () => {
  for (const oneOf of [
    [
      {
        type: "object",
        properties: { action: { const: "inspect" }, url: { type: "string" } },
        required: ["action", "url"],
      },
      {
        type: "object",
        properties: { action: { enum: ["inspect", "bind"] }, username: { type: "string" } },
        required: ["action", "username"],
      },
    ],
    [
      { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
      { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    ],
  ]) {
    const entry = {
      ...createGitToolEntry(),
      inputSchema: { oneOf },
      runtimeInputSchema: undefined,
    };
    assert.match(feedback({ action: "inspect" }, entry), /invalid_union/);
  }
});

test("Git discovery instructions make local-vs-remote boundary and URL requirements explicit", () => {
  const description = createGitToolEntry().metadata.description;
  assert.match(description, /use the Bash tool instead/i);
  assert.match(description, /inspect.*bind.*require.*url/i);
  assert.match(description, /git remote get-url/);
  assert.match(description, /--push/);
});

test("network actions still use their original remote/ref contract without requiring a URL", () => {
  const entry = createGitToolEntry();
  for (const action of ["fetch", "push", "ls-remote"]) {
    const prepared = prepareInitialToolExecutionInput({ entry, input: { action } });
    assert.equal(
      validateInitialModelToolInput(prepared.input, entry, prepared.runtimeValidationIssues),
      undefined,
    );
    assert.equal((prepared.input as { remote: string }).remote, "origin");
  }
  const message = feedback({ action: "fetch", refs: [7] });
  assert.match(message, /`refs\[0\]` type is expected as `string`.*`number`/);
  assert.doesNotMatch(message, /`url`|username|expectedRevision/);
});

test("network actions point a misplaced URL field to the configured remote name", () => {
  for (const action of ["fetch", "push", "ls-remote"]) {
    const message = feedback({
      action,
      url: "https://example.invalid/private.git",
      refs: [7],
    });
    assert.ok(message.includes("configured remote name"));
    assert.match(message, /refs\[0\]/);
    assert.doesNotMatch(message, /example\.invalid/);
  }
});

test("network actions guide misplaced branch and disallowed flags without echoing values", () => {
  const branchMessage = feedback({ action: "push", branch: "secret-branch-name" });
  assert.match(branchMessage, /`refs`/);
  assert.doesNotMatch(branchMessage, /secret-branch-name/);

  const flagMessage = feedback({ action: "push", flags: ["-u"] });
  assert.match(flagMessage, /--set-upstream/);
  assert.match(flagMessage, /forced push is not permitted/i);
});
