import ts from "typescript";
import {
  clearExact,
  cloneValue,
  collapse,
  collapseInto,
  emptyValue,
  HEAP_MUTATORS,
  isDirectCallee,
  isJsonStringify,
  mergeInto,
  singleOcc,
  type AbstractValue,
} from "./domain.js";
import type { EvalContext, Evaluator } from "./taint.js";
import { applySuperCall } from "./classes.js";
import { handleArrayMethod } from "./array-methods.js";
import { handlePromiseReject, isPromiseReject } from "./promise-ops.js";
import { callbackSemanticsOf, isForeignMember } from "./callbacks.js";
import { handleHeapMutator, handleObjectAssign, isObjectAssign } from "./heap-ops.js";
import { handleAsk, handleJoin, handleWorldRead } from "./relays.js";
import {
  applyCallbackFns,
  applyPessimistically,
  recordCall,
  recordPhCallActuals,
  substitute,
} from "./call-primitives.js";

export { applyCallbackFns, applyPessimistically, recordCall };

/**
 * Call and relay transfer rules: the facade sinks (`ask`, `files.*`), the relay
 * nodes (`Promise.all` joins and promoted iteration fan-outs), heap mutators, and
 * script-local / higher-order function calls with context-sensitive summaries. These
 * live apart from the core evaluator (taint.ts) but operate on the same `Evaluator`
 * instance.
 */

export function evalCall(ev: Evaluator, node: ts.CallExpression, ctx: EvalContext): AbstractValue {
  const actorId = ev.s.actorByCall.get(node);
  if (actorId !== undefined) return singleOcc(actorId, true);

  // `super(args)` inside a derived constructor applies the base class's constructor with
  // the actuals (param write-back + placeholder actuals), so a base ctor that stores an
  // argument in `this` sees the derived `new`'s arguments. Without this the base ctor's
  // parameters would resolve to nothing (a dropped may-flow). Returns nothing.
  if (node.expression.kind === ts.SyntaxKind.SuperKeyword) {
    applySuperCall(ev, node, ctx);
    return emptyValue();
  }

  const askId = ev.s.askByCall.get(node);
  if (askId !== undefined) return handleAsk(ev, node, askId, ctx);

  const world = ev.s.worldByCall.get(node);
  if (world !== undefined) return handleWorldRead(ev, world.id, world.args, ctx);

  const join = ev.s.joinByCall.get(node);
  if (join !== undefined) return handleJoin(ev, node, join.id, join.arg, ctx);

  if (ts.isPropertyAccessExpression(node.expression)) {
    const cand = ev.s.candByCall.get(node);
    if (cand !== undefined) return handleArrayMethod(ev, node, cand, ctx);
    if (isJsonStringify(node.expression)) {
      return node.arguments[0] === undefined
        ? emptyValue()
        : collapse(ev.evalExpr(node.arguments[0], ctx));
    }
    if (isPromiseReject(node.expression)) return handlePromiseReject(ev, node, ctx);
    if (isObjectAssign(node.expression)) return handleObjectAssign(ev, node, ctx);
    if (HEAP_MUTATORS.has(node.expression.name.text)) {
      // The name-only match used to swallow DISPATCH of a script-local method that
      // merely shares a mutator name (`inbox.add(item)` on `{ add(item) { … } }`): the
      // tracked function body was never applied, so its param actuals stayed empty, facade
      // sinks inside it resolved to nothing, and markCalled/promotion were skipped — an
      // under-approximation. Route by what the member actually HOLDS: tracked callables
      // dispatch as an ordinary call (actuals + write-back + return summary). The receiver
      // smear still runs first — a merged value may be EITHER a user object or a native
      // collection (`flag ? { add(…){…} } : new Set()`), and the smear only ADDS taint
      // (sound over-approximation, never a kill). Native collections carry no tracked fns
      // in their member slot (smear-on-read drops `.fns`), so they keep the pure-smear path.
      const smear = handleHeapMutator(ev, node, node.expression, ctx);
      const memberVal = ev.evalExpr(node.expression, ctx);
      const hasTrackedFns = [...memberVal.fns].some((fn) => ev.s.fnId.has(fn));
      return hasTrackedFns ? handleGenericCall(ev, node, ctx) : smear;
    }
    // `.call` / `.apply` / `.bind` on a script-local function receiver reshape the actuals
    // before they reach the callee's positional parameters. Only intercepts when the
    // receiver actually carries a script-local function; otherwise defers to the generic
    // path (which still applies function-valued ARGUMENTS pessimistically — the keystone).
    const forwarded = handleInvocationForwarding(ev, node, node.expression, ctx);
    if (forwarded !== undefined) return forwarded;
    // A deferred continuation (`p.then(cb)`, `p.catch(cb)`, `p.finally(cb)`) runs its callback
    // after the RECEIVER settles: record the receiver's value as the settle oracle at the
    // receiver expression's position — the key the ordering walk reads before it inlines the
    // callback body. Recording only; the call's
    // own transfer (the keystone below) is untouched.
    // Keyed by the MEMBER NAME token (`then`): a chain's receivers all start at the same
    // offset (`p.then(a).finally(b)` — both receivers begin at `p`), and an await operand
    // never starts at a member name, so this key collides with nothing.
    if (callbackSemanticsOf(node, ev.checker, ev.s.program)?.deferred === true) {
      const receiver = node.expression.expression;
      ev.s.mergeSink(
        ev.s.awaitVal,
        node.expression.name.getStart(ev.s.scriptFile),
        collapse(ev.evalExpr(receiver, ctx)),
      );
    }
  }

  return handleGenericCall(ev, node, ctx);
}

function handleGenericCall(
  ev: Evaluator,
  node: ts.CallExpression,
  ctx: EvalContext,
): AbstractValue {
  const { explicit, places, tail } = buildActuals(ev, node.arguments, ctx);
  return applyCall(ev, node.expression, explicit, ctx, places, tail, node);
}

/**
 * Evaluate an actual-argument list into positional values, their place aliases (for
 * parameter write-back), and an optional inexact TAIL. Positional certainty ends at the
 * first `...spread`: the spread element (and every actual after it) folds into one
 * collapsed, exactness-cleared tail that binds to every parameter at index >= the spread's
 * position — the runtime unpacking length is unknown, so the smear is the sound baseline.
 * `f(...pair)` evaluated the spread as ONE actual at index 0, so params >= 1
 * resolved to nothing (a dropped may-flow: `pair[1]` never reached `f`'s second param).
 */
function buildActuals(
  ev: Evaluator,
  argsNodes: readonly ts.Expression[],
  ctx: EvalContext,
): {
  explicit: AbstractValue[];
  places: (AbstractValue | undefined)[];
  tail: AbstractValue | undefined;
} {
  const spreadIndex = argsNodes.findIndex((a) => ts.isSpreadElement(a));
  if (spreadIndex < 0) {
    const explicit = argsNodes.map((a) => ev.evalExpr(a, ctx));
    return {
      explicit,
      places: argsNodes.map((a, i) => ev.argWriteBackPlace(a, explicit[i] as AbstractValue)),
      tail: undefined,
    };
  }
  const explicit = argsNodes.slice(0, spreadIndex).map((a) => ev.evalExpr(a, ctx));
  const places = argsNodes
    .slice(0, spreadIndex)
    .map((a, i) => ev.argWriteBackPlace(a, explicit[i] as AbstractValue));
  const tail = emptyValue();
  for (const arg of argsNodes.slice(spreadIndex)) collapseInto(tail, ev.evalExpr(arg, ctx));
  return { explicit, places, tail: clearExact(tail) };
}

/**
 * `.call` / `.apply` / `.bind` on a script-local function receiver. Returns undefined when
 * the receiver carries no script-local function (so the caller defers to the generic /
 * unknown path — which still applies function-valued ARGUMENTS pessimistically, preserving
 * the keystone rule for `someUnknown.call(null, cb)`). The facade-siting layer separately
 * rejects these methods on facade callables, so only ORDINARY script functions land here.
 */
function handleInvocationForwarding(
  ev: Evaluator,
  node: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  ctx: EvalContext,
): AbstractValue | undefined {
  const method = access.name.text;
  if (method !== "call" && method !== "apply" && method !== "bind") return undefined;
  const receiverVal = ev.evalExpr(access.expression, ctx);
  const fns = [...receiverVal.fns].filter((fn) => ev.s.fnId.has(fn));
  if (fns.length === 0) return undefined;
  const exact = fns.length === 1 && isDirectCallee(access.expression);
  if (method === "call") {
    // f.call(thisArg, a, b, …) ≡ f(a, b, …): drop the thisArg, shift actuals down one.
    // Otherwise the thisArg would occupy actual index 0, and f's param 0 would resolve to `null`.
    const { explicit, places, tail } = buildActuals(ev, node.arguments.slice(1), ctx);
    return applyToFns(ev, fns, exact, explicit, ctx, places, tail, receiverVal.bound, node);
  }
  if (method === "apply") {
    // f.apply(thisArg, argsArray) ≡ f(...argsArray): the args tuple's positional shape is
    // opaque, so smear its collapsed (inexact) taint across every parameter — an ordinary
    // actual at index 1 would never be read by any positional placeholder.
    const argsArray = node.arguments[1];
    const tail =
      argsArray === undefined ? emptyValue() : clearExact(collapse(ev.evalExpr(argsArray, ctx)));
    return applyToFns(ev, fns, false, [], ctx, undefined, tail, receiverVal.bound, node);
  }
  // f.bind(thisArg, ...prefix): the result is a new function value carrying f's `fns` plus
  // a bound prefix prepended to actuals at the eventual call. Composes with the receiver's
  // existing prefix (rebinding: `f.bind(null, a).bind(null, b)` → [a, b], earlier first).
  // bind previously produced f's substituted summary (no `.fns`), so `g()` was an
  // unknown call AND the prefix never reached f's params.
  const prefixArgs = node.arguments.slice(1).map((arg) => ev.evalExpr(arg, ctx));
  const out = emptyValue();
  for (const fn of receiverVal.fns) out.fns.add(fn);
  out.bound = [...(receiverVal.bound ?? []), ...prefixArgs];
  return out;
}

/**
 * Apply a callee to already-evaluated argument values. Shared by ordinary call
 * expressions and tagged templates (``tag`…${e}…` `` is the call `tag(strings, e, …)`).
 * Script-local callees route through their context-sensitive summary; unknown/library
 * callees widen (see {@link handleUnknownCall}). `argPlaces[i]`, when present, is the
 * live value of a place actual, used for parameter write-back. `tail`, when present, is an
 * inexact spread smear bound to every parameter at index >= `argVals.length`. `site` is the
 * call / tagged-template node the application is recorded against (the call oracle).
 */
export function applyCall(
  ev: Evaluator,
  calleeExpr: ts.Expression,
  argVals: AbstractValue[],
  ctx: EvalContext,
  argPlaces?: (AbstractValue | undefined)[],
  tail?: AbstractValue,
  site?: ts.Node,
): AbstractValue {
  const calleeVal = ev.evalExpr(calleeExpr, ctx);
  // A library / facade member is never a script function (see {@link isForeignMember}): the
  // callables a whole-value read smeared into the member slot are the receiver's contents,
  // not the callee. `then(a, b).finally(c)` would otherwise dispatch to a and b as `.finally`.
  const foreign =
    ts.isPropertyAccessExpression(calleeExpr) &&
    isForeignMember(calleeExpr.name, ev.checker, ev.s.scriptFile);
  const fns = foreign ? [] : [...calleeVal.fns].filter((fn) => ev.s.fnId.has(fn));
  if (fns.length === 0)
    return handleUnknownCall(ev, calleeExpr, calleeVal, argVals, ctx, tail, site);
  const exact = fns.length === 1 && isDirectCallee(calleeExpr);
  return applyToFns(ev, fns, exact, argVals, ctx, argPlaces, tail, calleeVal.bound, site);
}

/**
 * Apply a resolved set of script-local functions to actuals. `explicit[i]` binds param i;
 * when `tail` is present, every parameter at index >= `explicit.length` (up to each
 * callee's arity) also binds `tail` — an `apply` / spread smear whose positional extent is
 * unknown. `exact` is the dispatch's exactness: a direct single-fn call preserves it, a
 * widened dispatch (indirect / multi-fn) clears the recorded actuals and the return summary
 * so parameter-direct asks emit inexact edges.
 *
 * When `bound` (a `bind` prefix) is present, both alignments are unioned: once WITH the
 * prefix prepended (the genuinely-bound dispatch) and once WITHOUT it. `fns` is a set, so a
 * value merged from a bound and a plain function (`flag ? f : f.bind(null, a)`) can't say
 * which entry is bound; applying both alignments is sound whichever it is, and a bound
 * dispatch is inexact (the alignment is not proven).
 */
function applyToFns(
  ev: Evaluator,
  fns: ts.Node[],
  exact: boolean,
  explicit: AbstractValue[],
  ctx: EvalContext,
  argPlaces?: (AbstractValue | undefined)[],
  tail?: AbstractValue,
  bound?: AbstractValue[],
  site?: ts.Node,
): AbstractValue {
  const result = emptyValue();
  const hasBound = bound !== undefined && bound.length > 0;
  applyAligned(ev, fns, hasBound ? false : exact, explicit, ctx, argPlaces, tail, result, site);
  if (hasBound) {
    const prefixed = [...(bound as AbstractValue[]), ...explicit];
    const prefixedPlaces = [
      ...(bound as AbstractValue[]).map(() => undefined),
      ...(argPlaces ?? []),
    ];
    applyAligned(ev, fns, false, prefixed, ctx, prefixedPlaces, tail, result, site);
  }
  return result;
}

/** One alignment of {@link applyToFns}: bind `explicit`/`tail` to each callee and union the
 * recorded actuals + substituted return summaries into `result`. clearExact clones, so the
 * fns-binding and place write-back in recordCall stay live. */
function applyAligned(
  ev: Evaluator,
  fns: ts.Node[],
  exact: boolean,
  explicit: AbstractValue[],
  ctx: EvalContext,
  argPlaces: (AbstractValue | undefined)[] | undefined,
  tail: AbstractValue | undefined,
  result: AbstractValue,
  site?: ts.Node,
): void {
  const clear = !exact;
  for (const fn of fns) {
    const id = ev.s.fnId.get(fn);
    if (id === undefined) continue;
    const paramCount = (ev.s.fnParamSymbols.get(id) ?? []).length;
    const len = tail !== undefined ? Math.max(explicit.length, paramCount) : explicit.length;
    const args: AbstractValue[] = [];
    const places: (AbstractValue | undefined)[] = [];
    for (let i = 0; i < len; i += 1) {
      const explicitVal = i < explicit.length ? explicit[i] : undefined;
      args.push(explicitVal ?? (tail as AbstractValue));
      places.push(explicitVal !== undefined ? argPlaces?.[i] : undefined);
    }
    const recorded = clear ? args.map((a) => clearExact(a)) : args;
    recordCall(
      ev,
      id,
      ctx.regionStack,
      recorded,
      places,
      site === undefined ? undefined : { site, via: "callee" },
    );
    mergeInto(result, substitute(ev.s.summaryOf(id), id, args, clear));
  }
}

/**
 * Unknown / library call: the result is the union of the receiver's and arguments'
 * collapsed sets, exact preserved ("strings launder nothing"). AND — the keystone
 * rule — every script-local function among the arguments is pessimistically applied:
 * the library may invoke it with anything derived from the receiver or a sibling
 * argument, so each of its parameters receives that receiver ∪ siblings union with
 * exactness cleared, and its return summary joins the result (cleared). This closes
 * the higher-order laundering holes: `.then`/`.catch` callbacks (both directions),
 * `.replace(p, fn)`, `Array.from(xs, fn)`, a named callback to `.map`, an inline
 * callback to a non-whitelisted method (`.findIndex`). The old branch
 * collapsed the arguments (which drops `.fns`) and never visited the callback body,
 * so any taint the callback captured or returned was silently dropped.
 *
 * Separately captures PLACEHOLDER-parameter invocations for the promise machinery
 * ({@link handleNewUnknown} / {@link evalAwait}): a placeholder callee (`resolve(draft)` —
 * resolve is a param) records its args, and a placeholder-valued argument (`draft.then(onOk)`)
 * records the pot the unknown fn may invoke it with. Neither affects THIS call's result;
 * they seed `phCallActuals`, read only when the enclosing callback is applied as a promise
 * executor or a thenable's `then`.
 */
function handleUnknownCall(
  ev: Evaluator,
  calleeExpr: ts.Expression,
  calleeVal: AbstractValue,
  argVals: AbstractValue[],
  ctx: EvalContext,
  tail?: AbstractValue,
  site?: ts.Node,
): AbstractValue {
  const applied = emptyValue();
  if (ts.isPropertyAccessExpression(calleeExpr))
    collapseInto(applied, ev.evalExpr(calleeExpr.expression, ctx));
  for (const arg of argVals) collapseInto(applied, arg);
  if (tail !== undefined) collapseInto(applied, tail);

  const out = cloneValue(applied);

  // Pessimistic application of function-valued arguments (exactness cleared). The pot a
  // callback's parameters receive is the sibling DATA, not the callables themselves: a
  // function argument is the callback being invoked, not a value the library hands to a
  // sibling callback (mirrors {@link handleNewUnknown}). With the callables left in,
  // `draft.then(cb)` makes cb's parameter "maybe cb", so any unknown call on that parameter
  // inside the body (`Promise.resolve(text)`) re-applies cb to itself — a phantom recursion
  // the call oracle then inlines as a `loop` (reentrant-then-composition).
  const actual = clearExact(applied);
  actual.fns.clear();
  for (const arg of argVals) applyPessimistically(ev, arg, actual, ctx, out, site);
  if (tail !== undefined) applyPessimistically(ev, tail, actual, ctx, out, site);

  // Capture (b): a placeholder-valued argument may be invoked by the unknown fn with the
  // pot (`draft.then(onOk)` → onOk's invocations may see the receiver draft).
  for (const arg of argVals) recordPhCallActuals(ev, arg, actual);
  if (tail !== undefined) recordPhCallActuals(ev, tail, actual);
  // Capture (a): a direct call of a placeholder callee (`resolve(draft)`) passes its args
  // to that param's invocation.
  if (calleeVal.phs.size > 0) {
    const argPot = emptyValue();
    for (const arg of argVals) collapseInto(argPot, arg);
    if (tail !== undefined) collapseInto(argPot, tail);
    recordPhCallActuals(ev, calleeVal, argPot);
  }
  return out;
}

