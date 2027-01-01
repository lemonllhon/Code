# Computer Use

Fetch this reference on demand with
`nodeRepl.write(await agent.documentation.get("computer-use"))`. It largely repeats
the resident Computer Use skill, so read it only when you need an argument shape or
a response field that page does not give.

Control native apps on the user's computer by reading or operating UI. Prefer a
purpose-built skill, connector, API or CLI when one can complete the task.

- Use `node_repl` (JavaScript) for all Computer Use actions.
- Do not use AppleScript, `osascript`, JXA, System Events, shell commands, or any
  other UI-automation technology unless the user explicitly asks for it.
- Main agent only. Never delegate Computer Use to a subagent.
- Use only the APIs described here.

## Bootstrap every call

`mcp__node_repl__js` creates a fresh Worker per call. JavaScript globals, imports,
module cache and any binding do not survive into the next call, so `const app`
does **not** live past the end of the cell. The UI state itself does survive: the
host keeps each app's accessibility state and raster, and re-binding in the next
cell silently checks the window before accepting input.

The first executable statement of every CUA cell must be this bootstrap, and the
bootstrap and the actions must be in the **same** cell:

```js
const root =
  process.env.LCODE_CUA_PLUGIN_ROOT ??
  process.env.LCODE_PLUGIN_ROOT ??
  process.env.CLAUDE_PLUGIN_ROOT;
const { join } = await import("node:path");
const { pathToFileURL } = await import("node:url");
const { setupComputerUseRuntime } = await import(
  pathToFileURL(join(root, "scripts", "computer-use-client.mjs")).href
);
await setupComputerUseRuntime({ globals: globalThis });

const app = await agent.computerUse.getApp("Notes");
await app.click(42);
await app.getAXState();
```

## Background controls

For a named running app and a specific control, prefer `app.background` on
Windows, macOS and Linux. This also applies to voice instructions. Do not
activate the target. Use `await agent.computerUse.listApps()` and
`await agent.computerUse.computer.list_windows({ app_ref: { pid } })` to identify
one exact window. Bind `const app = await agent.computerUse.getApp({pid, window_id})`.
Never bind by display name for this operation. Ask if the target is ambiguous.

Read `(await app.getState()).elements` before each action. Match one enabled,
visible, non-sensitive element by role and name. Use its fresh index.

- `await app.background.click(index)` requires the `press` action.
- `await app.background.typeText(index, text)` inserts literal text at the
  editable control's caret. Skip the focus click. Never implicitly submit.
- `await app.background.setValue(index, value)` replaces the entire readable
  value. Only use it for an explicit replacement on a `set_value` field.
- `await app.background.scroll(index, "down")` requests one `scroll_down`
  action. The other directions require their own advertised scroll actions.

These actions use accessibility only. The app itself can open a dialog or
change focus. If the user requires uninterrupted focus, explain this limitation
before acting. Inspect the result before continuing. Stop on takeover, loss of
identity, unsupported controls or uncertain delivery. Do not retry or substitute
an event click, coordinates, key, paste, shell command or foreground activation.
Keep approval requirements and the separate browser tab safety rules. If a
foreground action would be necessary, explain the limitation first.

## API

```typescript
type Vec2 = [x: number, y: number];
type ObservationOptions = { emit?: boolean };
type StateOptions = ObservationOptions & { disableDiffing?: boolean };
type StateAndScreenshot = { state: string; screenshot?: Uint8Array };
type Direction = "up" | "down" | "left" | "right" | "u" | "d" | "l" | "r";
type MouseButton = "left" | "right" | "middle" | "l" | "r" | "m";
type SelectionType = "text" | "cursor_before" | "cursor_after";
type Strategy = "auto" | "a11y" | "event";
type Transition =
  | { kind: "appears" | "disappears"; role: string; name: string; timeoutMs?: number }
  | { kind: "changed"; index: number; timeoutMs?: number };
type Scrolled = { kind: "scrolled"; index: number; timeoutMs?: number };
type Checked = { kind: "checked"; equals: boolean; timeoutMs?: number };
type Value = { kind: "value"; index: number; equals: string; timeoutMs?: number };
type Outcome = {
  type: "lcode_cua_outcome";
  status: "confirmed" | "unconfirmed" | "not_executed";
  dispatch: "sent" | "possibly_sent" | "not_sent";
  reason: string;
  retryable: false;
  observations: number;
  elapsedMs: number;
};

type ClickOptions = {
  mouseButton?: MouseButton;
  clickCount?: number;
  modifiers?: string; // "cmd+shift"; macOS cmd, Linux/Windows ctrl
  strategy?: Strategy;
};
type SelectTextOptions = { prefix?: string; suffix?: string; selectionType?: SelectionType };
type PasteOptions = { format?: "text" | "md" | "html" };
type PressKeyOptions = { holdSeconds?: number; strategy?: Strategy };
type ScrollOptions = { strategy?: Strategy };
type DragOptions = { modifiers?: string; strategy?: Strategy };

type AXElement = {
  index: number;
  role: string;
  name?: string | null;
  focused?: boolean;
  editable?: boolean;
  sensitive?: boolean;
  enabled?: boolean;
  visible?: boolean;
  kind?: string;
  title: string | null;
  value: string | null;
  actions: string[];
};

interface Target {
  // External browser only. Keep the current tab and verify each sibling closure.
  closeOtherTabs(expectedWindowTitle: string, options?: {background: boolean}): Promise<{ closed: number; remaining: number }>;
  getState(): Promise<{app: AppRef; window: {window_id: number; focused: boolean}; elements: AXElement[]; text: string}>;
  readonly background: {
    click(index: number): Promise<void>;
    typeText(index: number, text: string): Promise<void>;
    setValue(index: number, value: string): Promise<void>;
    scroll(index: number, direction: "up" | "down" | "left" | "right"): Promise<void>;
  };
  clickAndType(index: number, text: string): Promise<void>;
  typeAtFocus(text: string): Promise<void>;
  getAXState(options?: StateOptions): Promise<string>;
  getScreenshot(
    options?: ObservationOptions & { compareWithPrevious?: boolean },
  ): Promise<Uint8Array>;
  getAXStateAndScreenshot(
    options?: StateOptions & { compareWithPrevious?: boolean },
  ): Promise<StateAndScreenshot>;
  elements(): Promise<AXElement[]>;

  paste(text: string, options: PasteOptions & { verify: Value }): Promise<Outcome>;
  paste(text: string, options?: PasteOptions): Promise<void>;
  click(
    target: number | Vec2,
    options: ClickOptions & { verify: Checked | Transition },
  ): Promise<Outcome>;
  click(target: number | Vec2, options?: ClickOptions): Promise<void>;
  drag(from: number | Vec2, to: number | Vec2, options?: DragOptions): Promise<void>;
  pressKey(key: string, options: PressKeyOptions & { verify: Transition }): Promise<Outcome>;
  pressKey(key: string, options?: PressKeyOptions): Promise<void>;
  scroll(
    target: number,
    direction: Direction,
    pages: number,
    options: { verify: Scrolled; strategy?: Strategy },
  ): Promise<Outcome>;
  scroll(
    target: number | Vec2,
    direction: Direction,
    pages?: number,
    options?: ScrollOptions,
  ): Promise<void>;
  selectText(elementIndex: number, text: string, options?: SelectTextOptions): Promise<void>;
  setValue(
    elementIndex: number,
    value: string,
    options: { verify: { kind: "value"; timeoutMs?: number } },
  ): Promise<Outcome>;
  setValue(elementIndex: number, value: string): Promise<void>;
  typeText(text: string, options: { verify: Value }): Promise<Outcome>;
  typeText(text: string): Promise<void>;
  performSecondaryAction(
    elementIndex: number,
    action: string,
    options: { verify: Transition },
  ): Promise<Outcome>;
  performSecondaryAction(elementIndex: number, action: string): Promise<void>;
}

interface App extends Target {}

// Observe a foreground app via app.getState() first. A named editable field accepts
// clickAndType(index, text). For an existing focused field use typeAtFocus(text).
// Both require a unique non-sensitive target, keep literal text and omit Enter.
// Re-observe uncertain outcomes. Never replay the complete sequence.

type AppRef = { name?: string; bundle_id?: string; pid?: number; window_id?: number };

type AppInfo = {
  pid: number;
  name: string | null;
  bundle_id: string | null;
  active: boolean;
};
type State = { apps: AppInfo[] };

type AccessStatus = {
  ready: boolean;
  accessibility: "granted" | "denied" | "unknown";
  screenRecording: "granted" | "denied" | "unknown";
  message?: string;
};

// Every registered tool is a method here, on every platform. See "Tool results"
// for what a call resolves to.
type Computer = { readonly target: "mac" | "windows" | "linux" } & Record<
  string,
  (args?: object) => Promise<unknown>
>;

declare const agent: {
  computerUse: {
    getState(options?: ObservationOptions): Promise<State>;
    getApp(target: string | AppRef): Promise<App>;
    describePointer(target: {
      pid: number;
      window_id: number;
    }): Promise<{ role: string; name: string | null; description: string | null }>;
    listApps(options?: ObservationOptions): Promise<AppInfo[]>;
    computer: Computer;

    requestAccess(capabilities?: string[]): Promise<AccessStatus>;
    stop(reason?: string): Promise<void>;
  };
};
```

`agent.computerUse.computer` exposes the low-level tool surface. Prefer the bound
API above; reach for a tool only for what the API does not express.

## Tool arguments

Every tool takes **one** arguments object; the names below are its keys, not
positional parameters. The Helper rejects unknown keys and reports missing or
malformed required objects. Keep `app_ref` nested:

```js
// right
await agent.computerUse.computer.get_app_state({
  app_ref: { bundle_id: "com.apple.Notes" },
  include_screenshot: true,
});
// wrong: `app_ref` is missing
await agent.computerUse.computer.get_app_state({
  bundle_id: "com.apple.Notes",
  include_screenshot: true,
});
```

```
list_apps({})
list_windows({app_ref})
get_app_state({app_ref, include_screenshot?=false, disable_diffing?=false})

left_click({target, mouse_button?="left", click_count?=1, modifiers?="",
           strategy?="auto", app_ref?, return_state?="none"})
left_click_drag({from_target, to, modifiers?="", app_ref?, return_state?="none"})
scroll({target, scroll_direction, scroll_amount, strategy?="auto", app_ref?,
       return_state?="none"})

type({text, target?, app_ref?, strategy?="auto", return_state?="none"})
set_value({target, value, strategy?="auto", app_ref?, return_state?="none"})
select_text({target, text_range?, app_ref?, return_state?="none"})
key({text, repeat?, hold_seconds?, app_ref?, strategy?="auto", return_state?="none"})
paste({text, format?="text", target?, app_ref?, return_state?="none"})
perform_action({target, action, app_ref?, return_state?="none"})

request_access({capabilities?})
stop_computer_control({reason?})
```

- `app_ref` — `{ name: "Notes" }` for a display name,
  `{ bundle_id: "com.apple.Notes" }` for an identifier, or `{ pid: 1234 }`.
  Add `window_id` to bind a single window. Low-level methods require an object.
  When the app is already open, call `list_apps({})`, then pass a PID from that
  inventory to `list_windows({ app_ref: { pid } })`. The Windows Helper can
  also look up an explicit PID directly in the UI Automation tree. A platform
  process listing alone cannot confirm that the Helper can observe its window.
- A pre-dispatch `app_not_found` or `invalid_request` from `list_windows` or
  `get_app_state` throws `ComputerUseError`. Its `code`, `dispatchStatus` and
  `actionSent` distinguish failed lookup from a possibly dispatched operation.
  Refresh the inventory after a stale reference and correct invalid parameters
  before calling again.
- A Windows app may expose a localized window title and a different process/Start
  Apps name. When the live title is unique, the Helper binds that app before
  attempting a launch.
- A custom-rendered window may have an incomplete accessibility tree. If the
  Helper identifies its process and window, `getApp` can bind that window.
  Call `app.getAXStateAndScreenshot()` to see its pixels and use the coordinates
  of that image. Binding alone leaves the session's last screenshot intact.

- `target` — `{type: "element", index}` for an accessibility element, or
  `{type: "coordinate", x, y}` for a raster pixel, optionally with `frame_id`. An
  element index addresses the last tree exposed to the caller for that window, so pass
  `app_ref` with the action to say which app it belongs to. A `frame_id` names one
  exact raster; omit it and the coordinate binds the session's most recent
  actionable raster. The bound API supplies one when this cell took a raster and
  omits it otherwise — either way you never handle a frame id.
- `scroll_direction` — `up | down | left | right`. `scroll_amount` is in pages,
  clamped to 0–100.
- `text_range` — `[start, length]` into the element's current value. `select_text`
  without it selects the whole value.
- `strategy` — `auto | a11y | event`. `auto` prefers accessibility and falls back
  to synthetic events; the other two force one path. `event` sends global input and
  requires the resolved target window to be frontmost. The Helper focuses that
  exact window once when needed, then rechecks identity, focus and geometry before
  sending input. Failure returns `FOREGROUND_REQUIRED` or `STALE_STATE` without
  sending input; it does not switch windows or repeat the attempt.
- `return_state` — `compact | full | none` (default `none`). Returns the app state
  in the same call, saving a separate observation. The bound API does its own
  observing, so this only matters when you call a tool directly.
- `modifiers` — a `+`-separated chord held for the duration of the action, e.g.
  `"cmd+shift"`.
- `repeat` — how many times `key` re-sends the chord. Use it instead of a loop of
  `pressKey` calls.

## Tool results

The bound API returns typed values. `computer.*` instead hands back what the tool
itself produced, after one unwrapping step, so a call resolves to one of three
shapes:

- **The parsed payload.** A result carrying exactly one text block is
  `JSON.parse`d for you, so you get the tool's own shape with no `content` to
  walk. `list_apps` and `list_windows` land here.
- **A plain string.** The same single-text-block result, when its text is not
  JSON. `get_app_state` without a screenshot lands here, so you get the rendered
  tree and nothing else: the `structuredContent` that carried `state_id` and the
  element rows does not survive the unwrap. Use a bound app's `elements()` for
  that table.
- **The raw MCP envelope,** `{ content: [...] }`. Returned unchanged for anything
  else, most often because `include_screenshot: true` added an image block. Read
  the blocks out of `content`; there is no parsed payload, and the envelope also
  carries host-only fields this contract does not cover.

So branch on the shape instead of assuming one:

```js
const wins = await agent.computerUse.computer.list_windows({
  app_ref: { name: "Notes" },
});
nodeRepl.write(`windows: ${JSON.stringify(wins)}`); // parsed payload

const shot = await agent.computerUse.computer.get_app_state({
  app_ref: { name: "Notes" },
  include_screenshot: true,
});
const image = shot.content.find((block) => block.type === "image"); // envelope
```

Never pass a whole envelope to `nodeRepl.write` or `JSON.stringify`: the image
block is large, and a bound app's `getAXStateAndScreenshot()` already submits the
picture for you.

## Windows

A capture is always scoped to one window of one app, so a multi-window app needs
you to say which window. `list_windows` returns one row per window, in the app's
own window order:

- `window_id` — stable integer. Pass it back inside `app_ref` to address that
  window.
- `title` — the window title; `""` or `null` for a window that carries none.
  `""` means the window has an `AXTitle` that is empty — a Qt or custom-drawn
  panel typically looks like this. `null` means the title could not be read at
  all, which happens both for an AX window whose `AXTitle` read fails and for a
  row the broker merged in from CoreGraphics, so it does not tell the two apart.
  Use `subrole` for that distinction.
- `subrole` — the window's `AXSubrole`, present only on a real AX window. A row
  merged in from CoreGraphics (a WindowServer surface the accessibility tree does
  not expose) has no `subrole` at all, so the field's presence is what separates
  "a window you can bind and operate" from "a leftover surface". Its own value
  discriminates weakly: a survey of 34 windows across 30 apps found 31 of them
  reporting `AXStandardWindow`, with `AXDialog` the only other value that carried
  information. macOS only.
- `text_preview` — a content sample for a window with no usable title: the first
  few strings found inside it, joined and truncated. **Never an identifier.** The
  order comes from the accessibility child order, which is creation order and
  carries no semantic guarantee — in the same app a dialog yields its heading
  while a main window yields toolbar noise. It is collected only when `title` is
  empty, omitted when nothing could be collected, and it can contain whatever the
  window displays, including the user's own data. Read it as a hint for choosing
  which window to observe, then confirm by observing that window. macOS only.
- `bounds` — `[x, y, width, height]` in global screen points. Diagnostic only:
  these must never be copied into a coordinate target.
- `main` — the app's AX main window. `focused` — the app's AX focused (key)
  window. Neither one means the app is the system-frontmost application;
  `listApps()` reports that as `active`.
- `onscreen` — `false` marks a window CoreGraphics still owns after the app closed
  its real windows. That row is neither user-visible nor operable, so skip it when
  choosing a target. It carries a different meaning from occluded or minimized,
  both of which stay operable and stay `true`.
- `index` — the row's position in this response, not an element index and not a
  window id.

Bind a window and every call in that cell stays on it:

```js
const app = await agent.computerUse.getApp({ pid: 23192, window_id: 27367 });
await app.getAXState();
```

`agent.computerUse.getWindow(target, windowId)` binds the same way and reads
better when the target is a name. Either form throws `STALE_STATE` when that
window cannot be resolved, instead of quietly capturing a different one.

Without a `window_id` the app's main/key window is captured, and that resolution
runs again on **every** observation. A modal that opened since the last
observation therefore becomes the captured window. Element indices are
per-window and are renumbered by each observation, so an index taken before the
window changed can address an unrelated control afterwards.

So when an action fails unexpectedly, or the tree reads like a different part of
the app, check the observation's `window` block first: a modal dialog appears
there as the captured window. Read its contents, then decide. Do not dismiss an unexpected dialog without
authorization. Observe again after handling it. When the dialog _is_ the task, act on it.
Judging "my previous action worked" from a tree that turns out to be the dialog's
is the specific mistake this section exists to prevent: the element you were
looking for is absent because you are reading a different window, not because
the action removed it.

## Observe safely before continuing

For a pointing question use `await agent.computerUse.describePointer({ pid, window_id })`
with a specific running window selected by the user. Write only the result needed
to explain the control. This read-only call returns its role and public labels.
It neither clicks nor authorizes an action. Stop if the Helper, permissions,
pointer location or target cannot be verified. Do not substitute a screenshot.

Await each action. If focus, target or a visible menu or dialog changes unexpectedly,
pause and observe the intended window again. Never fall back to guessed coordinates.
After a correction discard old targets and plans. Reconfirm a changed recipient,
content or consequence before acting. Respect a takeover for the entire turn.

Use the following conditions only with evidence from the same observed window.

- `{ kind: "disappears", role, name }` waits for a unique, initially visible control
  to leave the tree. A missing progress message alone cannot establish success.
- `{ kind: "changed", index }` checks for a different readable value on the same
  non-sensitive control. Use `value` when an exact final value matters.
- `await app.scroll(panel.index, "down", 1, { verify: { kind: "scrolled", index: panel.index } })`
  checks motion of multiple visible rows within that panel. Insufficient or ambiguous
  anchors prevent confirmation. Do not keep scrolling blindly.

Only when the task already calls for screenshots, two explicit screenshot reads
with `{ compareWithPrevious: true }` in the same cell can emit a local
`lcode_cua_visual_hint`. Its `sameBytes` field compares encoded frames. It says
nothing about completion or permission. No extra captures are taken.

## Verified actions

Pass `verify` only to the bound methods listed above. The SDK pins the observed
PID and window ID, reads the current accessibility tree, submits the action at
most once and checks only the requested evidence. It displays a compact outcome
and returns the same object. It does not capture screenshots during verification.

Choose one applicable example at a time, using indices from a recent observation.

```js
await app.setValue(field.index, text, { verify: { kind: "value" } });
await app.click(box.index, { verify: { kind: "checked", equals: true } });
await app.click(save.index, {
  verify: { kind: "appears", role: "status", name: "已保存", timeoutMs: 2500 },
});
```

- `value` compares exact complete text on the same readable control. For
  `typeText` and `paste`, include the focused editable control's `index` and
  its expected full value in `equals`. Never verify passwords. Rich paste
  checks plain text only and cannot prove formatting.
  A focused container and its focused editable descendant can coexist. If a
  second editable field reports focus, stop and check the intended target.
  Verified paste passes `target: { type: "element", index }` and requires
  `pasteTarget` support from the active Helper. HTML and Markdown also require
  `richPaste`. Do not remove the target or change formats after rejection.
- `checked` requires a single click on a checkbox index and a boolean state.
  Both field checks require a unique stable control ID. If the value is already
  correct, `not_executed` with `already_satisfied` skips the write.
- `appears` checks that one visible control with this exact role and name is
  newly present. Use a known status specific to this action. A previous success
  message returns `not_executed` with `already_visible`. It cannot prove that
  the new request succeeded.

Default readback budget is 1500 ms, configurable from 1 to 5000 ms. A separate
preflight uses the same bound. Broker action timeouts still apply. A missing
window ID, changed target, denied permission or unusable condition can prevent
dispatch. Await each outcome. Do not run other actions in parallel.

Only `confirmed` establishes the requested UI evidence. `not_executed` means
no write was sent. `unconfirmed` means the write was sent or may have arrived.
Do not send it again, including via a shortcut or another tool. Reobserve
read-only when permitted, report uncertainty if it remains, and stop immediately
on cancellation or access refusal. No input, screenshot or accessibility tree
is included in the outcome.

## Workflow

After performing one or more UI actions, call `getAXState()` before deciding what
to do next: that is how you see what your actions did.

An element index addresses the app's most recent observation, so several actions
may reuse one index without re-observing between them — click an index, then type
into it, in the same cell. Observing renumbers the tree, so take indices from the
newest one. A vanished element fails closed with `ELEMENT_UNAVAILABLE`.

The accessibility tree comes back as a diff only against a tree this cell already
showed you, listing the removed, added and changed elements; the omitted rows are
unchanged and their indices stay valid. The first tree after binding, and the
first after a screenshot-only observation, are always complete. Pass
`{ disableDiffing: true }` for a full tree at any point. If a standalone
`getAXState()` reports no change, do not immediately repeat it without an
intervening action.

Minimize round trips while keeping the state fresh:

- Batch deterministic actions and the resulting `getAXState()` into one call.
- `agent.computerUse.getApp(...)` returns the binding and displays nothing; call
  `getAXState()` when you need to see the state.
- Prefer a directly relevant result already visible in the current state over
  opening broader intermediate UI such as "Show All".
- Once the requested result is visibly present, stop exploring and respond.

```typescript
await target.click(42);
await target.setValue(42, "openai.com");
await target.pressKey("Return");
await target.typeText("hello");
await target.scroll(42, "down", 1);
await target.scroll([640, 480], "down", 1);
await target.selectText(42, "hello");
await target.performSecondaryAction(42, "Expand");
await target.getAXState();
```

## Output

- For text, use `nodeRepl.write(...)`. For images, `nodeRepl.emitImage(...)`.
- `getAXState()`, `getScreenshot()`, `getAXStateAndScreenshot()`,
  `agent.computerUse.getState()` and `agent.computerUse.listApps()`
  **display their own result**; `agent.computerUse.getApp(...)` does not — it binds only. Never pass their return value to `write` or
  `emitImage`: a second raster in one result breaks the one-raster rule and the
  frame is removed entirely, leaving no picture at all. Pass `{ emit: false }` to
  suppress the display and still get the value back.
- Actions without `verify` display nothing and resolve to `undefined` on success.

## Errors

Actions without `verify` resolve to `undefined` when they succeed and throw `ComputerUseError`
when they do not. The fields you act on:

- `code` — `PERMISSION_DENIED`, `NOT_AUTHORIZED`, `APP_NOT_FOUND`,
  `APP_NOT_READY`, `AMBIGUOUS_APP`, `LAUNCH_FAILED`, `INVALID_APP`,
  `ELEMENT_UNAVAILABLE`, `STALE_STATE`, `NOT_SETTABLE`, `NOT_SELECTABLE`, `ACTION_UNAVAILABLE`,
  `FOREGROUND_REQUIRED`, `CONTROLLER_BUSY`, `CONTROL_STOPPED`, `SCREEN_LOCKED`,
  `HELPER_UNAVAILABLE`, `VERSION_MISMATCH`, `TIMEOUT`,
  `STRUCTURED_STATE_UNAVAILABLE`, `INTERNAL`.
- `actionSent` — whether the action may already have reached the app. Retry a
  non-idempotent action only when this is `false`; otherwise observe first.
- `FOREGROUND_REQUIRED` means event input could not establish the bound window's
  foreground state. Do not loop over focus/input; prefer a compatible semantic
  action or ask the user to select the target window. `STALE_STATE` after focus
  requires a new observation. Keep an explicit `window_id` for apps with sibling
  windows; an old reference is not permission to choose a different window.
- `retry` — `"reobserve"`, `"retry"` or `"never"`.

```js
try {
  await app.performSecondaryAction(7, "Show Menu");
} catch (e) {
  if (e.code === "ACTION_UNAVAILABLE") {
    await app.getAXState({ disableDiffing: true }); // the tree lists each element's actions
  } else if (e.code === "CONTROLLER_BUSY") {
    nodeRepl.write(`another LCode Computer Use session owns control: ${e.details.owner}`);
  } else if (e.actionSent) {
    await app.getAXState(); // may already have landed; look first
  } else throw e;
}
```

`CONTROLLER_BUSY` is never retryable. Report the owner from the error and ask the
user to close the other session. Stop immediately after `agent.computerUse.stop()`, a kill
switch, or a permission refusal, and do not switch to a different UI-automation
technology after an access refusal.

## Notes

- `elements()` returns the element table as data, including the rows the rendered
  tree trimmed for length, so filter it in JS instead of guessing a hidden index.
  It observes without displaying anything, which costs one broker round trip and
  makes the next `getAXState()` return a full tree rather than a diff — reach for
  it when the tree said `indices are sparse`, not on every turn.
- A container can also report only part of its children, and that is a different
  limit from the one above: the header says `showing A-B of N items`, and those
  rows never entered the observation, so `elements()` does not recover them
  either. This is what a long list or a spreadsheet grid looks like — the rows you
  need may simply have no index. Reach the rest through the app itself: scroll the
  container and observe again, or move the app's own selection (arrow keys, a
  Name Box, a search field) and read the value back from the focused element.
- Prefer element-index actions over coordinate actions whenever an accessibility
  element is available. They are semantic, precise, background-safe and do not
  steal the user's focus. Fall back to a screenshot and coordinates only when
  accessibility cannot locate or express the target.
- Coordinates are integer pixels of the **latest returned raster**. Take them only
  by looking at that raster. Element and window bounds in the tree are diagnostic
  global screen points and must never be used as a coordinate. The SDK binds the
  raster internally; you never pass a frame id.
- A pointer action can be accepted and still do nothing where you aimed. Some apps
  ignore the position carried by a synthesized pointer event and act on wherever the
  real pointer happens to sit, so the same coordinate produces a different result
  depending on where the user left the mouse. The next observation says so with
  `[effect_evidence unchanged]`; when it does, **do not repeat the coordinate** —
  act on an element index, or drive the app from the keyboard (arrow keys,
  shortcuts, or a value typed into a field). Event keyboard input also requires
  the checked target window to be foreground.
- The tree always lists each element's `actions`. `performSecondaryAction` accepts
  only an action the element advertises — do not guess one.
- `selectText` locates text inside an editable element. Use `prefix`/`suffix` to
  disambiguate repeated matches and `selectionType` to place the cursor instead of
  selecting. An ambiguous match is refused rather than resolved to the first hit.
- `pressKey` accepts xdotool-style keysyms as well as short names: `"a"`,
  `"Return"`, `"Tab"`, `"Control_L+a"`, `"super+c"`, `"Up"`. macOS uses `cmd`;
  Linux and Windows use `ctrl`. `{ holdSeconds }` holds the key or chord.
- Prefer `setValue` for settable plain text fields. Plain `paste` types text directly.
  HTML and Markdown require the richPaste capability and an active desktop turn.
  Rich paste keeps basic formatting, removes attributes and external resources,
  and temporarily borrows the text clipboard. It refuses unsupported clipboard
  formats and preserves newer copies. Check the focused field before and after.
  A change in the focused value can confirm input but cannot confirm formatting.
  If dispatch is uncertain, observe the result before making another edit.
- There is no need to open or launch apps; `agent.computerUse.getApp(...)` launches the app in
  the background if it is not already running. There is no separate launch tool.
  Its argument is a display name, a
  bundle identifier, or the same `{name|bundle_id|pid}` object the tools take.
  For a string the SDK sends a
  dotted, space-free string as `bundle_id` and anything else as `name`, and
  retries with the other field once if the app is not found, so either form
  works. There is no path form: `app_ref` has no path field.
  Observation and semantic actions do not automatically focus a window. Event
  input, launching and restoring a window can affect focus; prefer semantic actions
  when available and request screenshots only when needed.
- Observations wait an appropriate amount of time before capturing. Do **not**
  pause or delay (no `setTimeout`) before getting UI state; rely on that wait.
- When the state does not show what you expected, observe once more before trying
  a different approach: an animation or a load may still have been in flight.

Persist until the request is fully completed end to end. Attempting an action is
not completion: verify that the returned UI state visibly shows the requested
result. If an action leaves the state unchanged, produces no results, or only
reaches an intermediate page, try another approach. Respond only after the
requested state is visibly present, or explain a concrete blocker you cannot
resolve.

## Native browser tabs

For an explicit request to close other tabs, use the foreground external browser window and pass its observed title to `await app.closeOtherTabs(expectedWindowTitle)`. Only when the user explicitly requests the background browser, bind the unique window with `getApp({pid, window_id})` and call `await app.closeOtherTabs(expectedWindowTitle, {background:true})`. This uses only native button presses on a compatible Windows Helper. The browser may activate itself. Do not proceed if the user forbids focus changes. Never silently switch a failed foreground call to a background one. The Windows Helper must support renewing native tab handles. The selected tab is preserved. A changed title, repeated tab title, pinned sibling, overlay, manual takeover, or unclear result stops the operation. When an error reports `details.confirmedClosed`, that count covers only verified removals. Never repeat the sequence or send a close shortcut to compensate.
