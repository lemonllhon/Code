---
name: computer-use
description: "Use when a task needs a native desktop app's own UI or the OS. For anything inside a web page, use Browser Use. Main agent only."
---

# Computer Use

Read or operate the UI of native apps on the user's computer.

- For explicit native mouse or keyboard instructions use managed Computer Use.
  For other tasks prefer a dedicated connector, API, CLI or skill when suitable.
- Use Browser Use for web content on a connected browser. An external Chrome or
  Edge window has its own native tab strip. Never substitute the embedded browser.
- For an explicit request to close other tabs in that external window, verify the
  intended foreground window and keep the user's active tab selected. Bind the
  exact PID and window ID. In the bootstrap cell call
  `await app.closeOtherTabs(expectedWindowTitle)` once with the observed window title.
  Only for an explicitly requested background browser on Windows, bind the uniquely identified
  window via `getApp({pid, window_id})` and use `await app.closeOtherTabs(expectedWindowTitle, {background:true})`.
  This requires a compatible Helper and native press support. Chrome may bring itself to the
  front after a press. If the user forbids any focus change, stop and explain.
  The foreground action uses managed left clicks. Both actions check every result. Do not press the shortcut
  for closing the active tab, switch tabs, or retry uncertain or partial results.
  For multiple windows, pinned tabs, ambiguous titles, save prompts or lost focus,
  stop and explain what remains. Keep confirmation and approval requirements.
- Do not use AppleScript, `osascript`, JXA, System Events, PowerShell/Win32 `user32` `SendInput`/`SendKeys`
  scripts, temporary `.ps1` files, shell commands, or any other UI-automation technology unless the user
  explicitly asks for that technology.
- Do not call `TodoWrite` for short, direct desktop or browser operations.
- When clicking native browser chrome (tab close `×` buttons, address bar, toolbar buttons), read
  the accessibility `elements` returned by `app.getState()` and click the matching button `index`
  instead of passing `{ emit: false }` and guessing pixel coordinates from a screenshot.
- To launch or bind an app, use `await agent.computerUse.getApp(appName)` (there is no `launch_app`
  method). Always pass a fresh `{ pid }` object from `listApps()` into
  `agent.computerUse.computer.list_windows({ app_ref: { pid } })`.
- If `SetForegroundWindow was denied` or `paused_by_user` occurs, stop and briefly tell the user rather
  than writing shell scripts or restarting/killing their app.
- Main agent only. Never delegate Computer Use to a subagent.

## Bootstrap every call

Each `mcp__node_repl__js` call runs in a fresh Worker. Globals, imports, module
cache and any binding are gone by the next call, so `const app` does not survive
the end of the cell. The UI state does survive, so re-binding in the next cell is
cheap.

Put the bootstrap and the actions in the **same** cell, bootstrap first:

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

## Direct desktop and voice commands

For a foreground desktop click, shortcut or dictation, use the accessibility tree
to locate the control and prefer managed events to perform the requested input.
Use the supplied foreground PID and window ID. In the bootstrap cell bind
`const app = await agent.computerUse.getApp({pid, window_id})` and inspect
`const { elements } = await app.getState()`. Match a unique visible, enabled
control and use its actual index. Avoid a separate inventory tour.

- Click with `await app.click(index, { strategy: "event" })`.
- For click then type, use `await app.clickAndType(index, text)`. It checks
  the click receipt and focused field before typing. For dictation into the
  existing focused field use `await app.typeAtFocus(text)`.
- Preserve literal text. Never append Enter, submit, or save without a request.
  Use `await app.pressKey(chord)` for an explicit key or shortcut.
- If the target cannot be identified, ask for the field name or focus. Stop on
  manual takeover, blocked permissions or uncertain delivery. Never work around
  these outcomes with a script or repeat the whole operation. Use the existing
  approval flow for sensitive actions.

## Accessibility first

For other UI tasks prefer accessibility actions. A target can react to a native
action by taking focus. Never force a switch back to the previous window.

1. Observe, then search the returned tree for the target by its role, name,
   title, value or other visible identity.
2. When a matching element exists, act on it by **index**. For a control that
   advertises a semantic action, `performSecondaryAction` is also correct.
3. For explicit whole-field replacement, prefer `setValue` on a settable element. Reach for
   `paste` only when the target is not settable or the content is rich text.
4. For these other tasks, use `pressKey` only when no element expresses
   the operation, or the user asked for keyboard interaction. Coordinates are the
   last fallback, for canvas, games and Electron content accessibility cannot see.

Some Windows apps render their content into a custom surface (for example a
single `MMUIRenderSubWindowHW` pane). A sparse tree in that case is expected, not
evidence that Computer Use is unavailable. When the Helper identifies the process
and window, `getApp` binds it even if its child tree is unreadable. Use
`app.getAXStateAndScreenshot()` to inspect the window before targeting pixels.
The runtime also resolves
a localized app name through a unique live window title before attempting a launch;
this does not require a product-specific name table or a DOM bridge.

Do not replace an available element action with a keyboard shortcut just because
the shortcut is shorter. Do not run both the accessibility and visual paths for
the same action.

**Observation works on a background app, screenshots included** — on any
display, including windows at negative coordinates.
`has_image: false` means the call did not ask for pixels (`getAXState`), never
that capture failed.

Success means the API accepted an action, not that the app acted. Typing into a
web-content editor can be accepted and change nothing, so re-observe to confirm
the text landed.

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
  modifiers?: string;
  strategy?: Strategy;
};
type SelectTextOptions = { prefix?: string; suffix?: string; selectionType?: SelectionType };
type PasteOptions = { format?: "text" | "md" | "html" };
type PressKeyOptions = { holdSeconds?: number; strategy?: Strategy };

interface Target {
  // External browser only. Keep the current tab and verify each sibling closure.
  closeOtherTabs(expectedWindowTitle: string, options?: {background: boolean}): Promise<{ closed: number; remaining: number }>;
  getState(): Promise<{app: AppRef; window: {window_id: number; focused: boolean}; elements: Array<{index:number; role:string; name?:string | null; editable?:boolean; focused?:boolean; visible?:boolean; enabled?:boolean; sensitive?:boolean;actions?:string[]}>; text: string}>;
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
  elements(): Promise<
    { index: number; kind: string; title: string | null; value: string | null; actions: string[] }[]
  >;

  paste(text: string, options: PasteOptions & { verify: Value }): Promise<Outcome>;
  paste(text: string, options?: PasteOptions): Promise<void>;
  click(
    target: number | Vec2,
    options: ClickOptions & { verify: Checked | Transition },
  ): Promise<Outcome>;
  click(target: number | Vec2, options?: ClickOptions): Promise<void>;
  drag(from: number | Vec2, to: number | Vec2, options?: { modifiers?: string }): Promise<void>;
  pressKey(key: string, options: PressKeyOptions & { verify: Transition }): Promise<Outcome>;
  pressKey(key: string, options?: PressKeyOptions): Promise<void>;
  scroll(
    target: number,
    direction: Direction,
    pages: number,
    options: { verify: Scrolled; strategy?: Strategy },
  ): Promise<Outcome>;
  scroll(target: number | Vec2, direction: Direction, pages?: number): Promise<void>;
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

type AppRef = { name?: string; bundle_id?: string; pid?: number; window_id?: number };
type AppInfo = { pid: number; name: string | null; bundle_id: string | null; active: boolean };
type State = { apps: AppInfo[] };

declare const agent: {
  computerUse: {
    getState(options?: ObservationOptions): Promise<State>;
    getApp(target: string | AppRef): Promise<App>;
    describePointer(target: {
      pid: number;
      window_id: number;
    }): Promise<{ role: string; name: string | null; description: string | null }>;
    listApps(options?: ObservationOptions): Promise<AppInfo[]>;
    computer: Record<string, (args: object) => Promise<unknown>>;

    requestAccess(capabilities?: string[]): Promise<Record<string, unknown>>;
    stop(reason?: string): Promise<void>;
  };
};
```

The full reference is `agent.documentation.get("computer-use")`, fetched on demand;
read it only for an argument shape or response field this page does not give.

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

## Verify consequential changes

Use `verify` when the expected result can be checked in the same window. Get
indices from the current tree. Choose an exact, known result. Never invent a
status label. For example, to save once and wait for a new visible status:

```js
const saved = await app.click(save.index, {
  verify: { kind: "appears", role: "status", name: "已保存", timeoutMs: 2500 },
});
```

For a field, use `await app.setValue(field.index, text, { verify: { kind: "value" } })`.
For a checkbox, use `await app.click(box.index, { verify: { kind: "checked", equals: true } })`.
Each call displays its outcome. Wait for it before deciding on the next action.
The SDK sends at most one action, then checks the tree without taking screenshots.

- `confirmed` means the requested evidence appeared. For rich paste this covers
  plain text only.
- `not_executed` means no action was sent. An `already_satisfied` field needs no
  change. An `already_visible` status does not prove a new save.
- `unconfirmed` means the action may have happened. Never repeat it or submit
  another way. Check the state read-only if allowed and report any uncertainty.

If the condition cannot be checked reliably, do not use a guessed substitute.
Stop on loss of permission or user takeover.

## The loop

Observe once, act, then observe again before deciding the next step.

`agent.computerUse.getApp(...)` binds an app and shows nothing; call `getAXState`
when you need to see its state. Binding also launches it if not running; there is
no separate launch tool. Its argument is a display name or a bundle identifier —
the same strings `listApps()` returns — or an `AppRef`.

When the user names an application, copy it character-for-character into the app
identifier. Do not translate, localize, normalize, shorten, or remove a suffix:
`{"name":"网易云音乐app"}` is not `{"name":"网易云音乐"}`; `{"name":"日历"}` is not
`{"name":"Calendar"}`. A rewritten name resolves to a different app or to nothing,
and the failure reads "app not found". If the exact string does not resolve, call
`agent.computerUse.listApps()` once and pick the matching identifier.

Batch related actions and a single closing observation into one cell:

```js
const app = await agent.computerUse.getApp("Notes");
await app.click(box);
await app.typeText("hello");
await app.pressKey("Return");
await app.getAXState();
```

An element index addresses that app's latest observation, so several actions may
reuse one index without re-observing between them — click an index, then type into
it, in the same cell. Observing renumbers the tree, so take indices from the newest
one. A vanished element fails closed with `ELEMENT_UNAVAILABLE`.

The tree comes back as a diff only against a tree this cell already showed you,
listing the elements that were removed, added or changed; unchanged rows are
omitted and their indices stay valid. The first tree after binding, and the first
after `getScreenshot` or `elements()`, are always complete. Pass
`{ disableDiffing: true }` for a full tree at any point. If a standalone
observation reports no change, do not immediately repeat it without an
intervening action.

A large tree is trimmed by priority (ancestors kept), the header says so, and
indices then skip numbers. `app.elements()` returns every element with its index,
trimmed ones included — filter it in JS, never guess an index.

A capture is scoped to one window: without a `window_id` the main/key window is
re-resolved every observation, so a modal that just opened becomes the captured
window. When an action fails or the tree reads like another part of the app, check
the observation's `window` — a dialog shows up there. Read it, then act on it, or
dismiss it (Escape or its own cancel) and observe again. A missing element is not
proof the action worked. Pin one with `getApp({pid, window_id})`; `list_windows`
has the id.

## Output

Observations display themselves: `getAXState`, `getScreenshot`,
`getAXStateAndScreenshot`, `getState` and `listApps` emit their own result.
Never pass their return value to `nodeRepl.write(...)` or
`nodeRepl.emitImage(...)`: a second raster in one result breaks the one-raster
rule and the frame is removed entirely, so you end up with no picture at all.
Pass `{ emit: false }` to suppress the display and still receive the value.

Action methods display nothing.

## Coordinates

Observations and semantic actions stay in the background. Before event input
(coordinates, keyboard or paste), the Helper focuses the bound window once and
checks its identity, foreground state and geometry again. If it reports
`FOREGROUND_REQUIRED`, do not repeat focus/input in a loop: use a suitable semantic
action or ask the user to select that window. On `STALE_STATE`, observe again.
Bind a known `window_id` when the app has chat, media or dialog sibling windows;
do not switch to an unbound app to work around a stale window.

Choose `x` and `y` only by looking at the current returned raster, with
`0 <= x < width` and `0 <= y < height` for that raster. Submit those integers
unchanged; CUA binds the current raster internally and owns every transform from
the returned raster to native dispatch. Element and window bounds are diagnostic
global screen points and must never be copied into a coordinate. When visual
fallback begins, discard coordinate-like numbers from earlier text or
accessibility results.

Act on the current raster when the target is clear; if it is too small or ambiguous,
re-observe rather than guessing at geometry.

A pointer action accepted with no change usually means the app acted where the real
pointer sits: repeating it will not help — use an element index or the keyboard.

A coordinate refusal may name an unexpected owner, or say the frame is stale — the
window moved, resized or was replaced. Observe again for a current raster, or act on
an element index, which does not depend on window geometry. Never move, resize or
close a window to make a coordinate land.

## Keyboard

`pressKey` takes a key or a `+`-separated chord and accepts both short names and
X keysym style: `"a"`, `"Return"`, `"Tab"`, `"Control_L+a"`, `"super+c"`, `"Up"`.
macOS uses `cmd`; Linux and Windows use `ctrl`. Use `{ holdSeconds }` to hold a
key or chord for a duration rather than simulating repeated presses.

Bind keyboard input to a specific app or element. For value replacement prefer `setValue` for settable
plain text fields. Plain `paste` types text. HTML and Markdown paste require
richPaste support, a live desktop turn and a restorable clipboard. Basic formatting
is preserved. Verify the focused field after pasting. If the result is uncertain,
observe before taking any further action. Never automatically repeat input.

For a focused editable field, verified typing or pasting pins the field index.
For example, use
`await app.paste(text, { verify: { kind: "value", index: field.index, equals: finalText } })`
when you know the complete expected plain text. Verified paste requires the
Helper's `pasteTarget` capability. If it is missing, stop and report the
limitation. Never drop the target or retry with another format.

`performSecondaryAction` accepts only an action the element advertises in the
current tree. Do not guess an action name.

At most one element is `focused` — the one holding keyboard focus; absent means
undetermined.

`selectText` locates text inside an editable element. Use `prefix`/`suffix` to
disambiguate repeated matches and `selectionType` to place the cursor instead of
selecting. An ambiguous match is refused rather than resolved to the first hit.

## Waiting

Observations wait for the UI to settle before capturing. Do not pause or delay
before reading state — no `setTimeout`, no polling loop.

## Errors and stopping

Actions without `verify` resolve to `undefined` on success and throw `ComputerUseError` otherwise:

- `code` — `PERMISSION_DENIED`, `NOT_AUTHORIZED`, `APP_NOT_FOUND`,
  `APP_NOT_READY`, `AMBIGUOUS_APP`, `LAUNCH_FAILED`, `INVALID_APP`,
  `ELEMENT_UNAVAILABLE`, `STALE_STATE`, `NOT_SETTABLE`, `NOT_SELECTABLE`, `ACTION_UNAVAILABLE`,
  `FOREGROUND_REQUIRED`, `CONTROLLER_BUSY`, `CONTROL_STOPPED`, `SCREEN_LOCKED`,
  `HELPER_UNAVAILABLE`, `VERSION_MISMATCH`, `TIMEOUT`,
  `STRUCTURED_STATE_UNAVAILABLE`, `INTERNAL`.
- `actionSent` — whether the action may already have reached the app. Retry a
  non-idempotent action only when this is `false`; otherwise observe first and
  decide from what you see.
- `retry` — `"reobserve"`, `"retry"` or `"never"`.

`CONTROLLER_BUSY` means another live LCode Computer Use session owns input. It is
never retryable: report the owner from the error and ask the user to close that
session.

Stop immediately after `agent.computerUse.stop()`, a kill switch, a permission
refusal, or a non-retryable error. Do not switch to a different UI-automation
technology after an access refusal.

Persist until the request is actually complete. Attempting an action is not
completion: verify the returned state visibly shows the result. If it is unchanged
or only intermediate, try another approach. Respond only when the requested state
is visibly present, or explain a concrete blocker you cannot resolve.

## Tool surface

`agent.computerUse.computer.<tool>(args)` is the low-level surface. Prefer the
bound-object API above; reach for a tool only for what the API does not
express — window enumeration, key repeat, or reading state back in the same
call. Arguments are strict: an undeclared key is refused. Each tool takes **one**
arguments object — the names below are its keys, not positional parameters:
`get_app_state({ app_ref: { bundle_id: "com.apple.Notes" }, include_screenshot: true })`.

Discover existing targets with `list_apps({})`. Pass a current PID from that
list to `list_windows({ app_ref: { pid } })`, then use its `window_id` to
bind a specific window. `list_windows({})` is invalid. A PID from system process
tools can exist without a window on the Helper's current desktop. If a PID
lookup fails, refresh the inventory and verify the target window is open on that
desktop before binding again. Use an installed app name to request launch.
Event input may focus the bound window as described above. Launching or restoring
a window can also affect focus; prefer the accessibility tree when pixels are not
needed.

```
list_apps({})
list_windows({app_ref})
get_app_state({app_ref, include_screenshot?=false, disable_diffing?=false})

left_click({target, mouse_button?="left", click_count?=1, modifiers?="",
           strategy?, app_ref?, return_state?})
left_click_drag({from_target, to, modifiers?="", app_ref?, return_state?})
scroll({target, scroll_direction, scroll_amount, strategy?, app_ref?,
       return_state?})

type({text, target?, app_ref?, strategy?, return_state?})
set_value({target, value, strategy?, app_ref?, return_state?})
select_text({target, text_range?, app_ref?, return_state?})
key({text, repeat?, hold_seconds?, app_ref?, strategy?, return_state?})
paste({text, format?="text", target?, app_ref?, return_state?})
perform_action({target, action, app_ref?, return_state?})

request_access({capabilities?})
stop_computer_control({reason?})
```

Low-level `app_ref` must be an object such as `{ name: "Notes" }`,
`{ bundle_id: "com.apple.Notes" }`, or `{ pid }`. The bound `getApp()` API also
accepts a string. A pre-dispatch `app_not_found` or `invalid_request` in
`get_app_state` or `list_windows` throws a `ComputerUseError`. Correct the
reference or rediscover the target before another call.
`scroll_direction` is `up|down|left|right`, `scroll_amount` is pages, `strategy`
is `auto|a11y|event`, and `return_state` is `compact|full|none` to return the app
state in the same call. For `target`, `text_range`, `modifiers` and the response
shapes, see `nodeRepl.write(await agent.documentation.get("computer-use"))`.

## Fast multi-step batching & narrow-target zoom

When a multi-step sequence is clear and reversible (for example clicking a search
field, typing text, and pressing Enter), run it in a single cell via
`agent.computerUse.computer.runBatch(steps, { stepDelayMs? })` (up to 16 steps)
so you avoid redundant model turns and cold Worker startups. On any failed step
the batch stops immediately without running remaining steps. For tiny controls on
high-DPI screens, compute a zoomed local crop and inverse screen mapping with
`agent.computerUse.computer.cropZoomRegion({ screenWidth, screenHeight, focusX, focusY, zoomFactor })`.
To visually point out a region or guide the user without clicking, call
`agent.computerUse.computer.highlightScreen({ x, y, width, height, label?, style?, ttlMs? })`,
`agent.computerUse.computer.showGuide({ fromX, fromY, toX, toY, label?, ttlMs? })`, or
`agent.computerUse.computer.clearOverlay({ id? })`.
