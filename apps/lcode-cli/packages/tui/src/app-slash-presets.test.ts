import assert from "node:assert/strict";
import test from "node:test";
import { filterSlashCommands } from "./app-input.js";
import { completeSlashCommand } from "./app-keyboard-helpers.js";
import { resolveComposerSubmittedText } from "./app-submit-resolver.js";

test("slash presets complete with arguments without taking over the plain command", () => {
  const commands = ["learn", "learn --memory", "memory"].map((name) => ({
    name,
    summary: name,
    usage: "/" + name,
  }));
  assert.equal(filterSlashCommands("/mem", commands)[0]?.name, "memory");
  assert.equal(filterSlashCommands("/memory", commands)[0]?.name, "memory");
  const choices = filterSlashCommands("/learn", commands);
  assert.deepEqual(
    choices.map((item) => item.name),
    ["learn", "learn --memory"],
  );
  const selection = { selectedIndex: 1 };
  let draft = "";
  assert.ok(
    completeSlashCommand(choices, selection, (text) => {
      draft = text;
    }),
  );
  assert.equal(draft, "/learn --memory ");
  assert.equal(
    resolveComposerSubmittedText({
      submittedValue: "/learn",
      slashSelection: selection,
      slashCommands: choices,
    }),
    "/learn --memory",
  );
});
