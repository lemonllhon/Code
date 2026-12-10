import type ts from "typescript";
import {
  addOcc,
  addPlaceholder,
  clearExact,
  collapse,
  collapseInto,
  emptyValue,
  mergeBound,
  mergeInto,
  phKey,
  VALUE_DEPTH_CAP,
  type AbstractValue,
} from "./domain.js";
import type { EvalContext, Evaluator } from "./taint.js";
import type { ApplicationVia } from "./state.js";

/**
 * Keystone application of every script-local function reachable in `source`: each of its
 * parameters receives `pot` (already exactness-cleared), and its substituted return summary
 * joins `out`. Shared by `handleUnknownCall` and `handleNewUnknown` (`new`).
 */
export function applyPessimistically(
  ev: Evaluator,
  source: AbstractValue,
  pot: AbstractValue,
  ctx: EvalContext,
  out: AbstractValue,
  site?: ts.Node,
): void {
  for (const fn of source.fns) {
    const id = ev.s.fnId.get(fn);
    if (id === undefined) continue;
    const actuals = (ev.s.fnParamSymbols.get(id) ?? []).map(() => pot);
    recordCall(
      ev,
      id,
      ctx.regionStack,
      actuals,
      undefined,
      site === undefined ? undefined : { site, via: "argument" },
    );
    mergeInto(out, substitute(ev.s.summaryOf(id), id, actuals, true));
  }
}

/**
 * Apply script-local functions handed to a per-element library call (`xs.map(review)`) with
 * positional actuals already shaped by the registry (element / whole / accumulator slots).
 * Records each as an `argument` application at `site` inside the candidate's region stack and
 * returns the union of the substituted return summaries (inexact: the dispatch is indirect).
 */
export function applyCallbackFns(
  ev: Evaluator,
  fns: readonly ts.Node[],
  actuals: AbstractValue[],
  regionStack: string[],
  site: ts.Node,
): AbstractValue {
  const out = emptyValue();
  for (const fn of fns) {
    const id = ev.s.fnId.get(fn);
    if (id === undefined) continue;
    recordCall(ev, id, regionStack, actuals, undefined, { site, via: "argument" });
    mergeInto(out, substitute(ev.s.summaryOf(id), id, actuals, true));
  }
  return out;
}

/** Record `value` against every placeholder-parameter carried by `source` (see phCallActuals). */
export function recordPhCallActuals(
  ev: Evaluator,
  source: AbstractValue,
  value: AbstractValue,
): void {
  for (const ph of source.phs.values()) ev.s.recordPhCall(phKey(ph), value);
}

export function recordCall(
  ev: Evaluator,
  id: number,
  regionStack: string[],
  argVals: AbstractValue[],
  argPlaces?: (AbstractValue | undefined)[],
  application?: { site: ts.Node; via: ApplicationVia },
): void {
  ev.s.markCalled(regionStack, id);
  if (application !== undefined) {
    const fn = ev.s.functions[id];
    if (fn !== undefined) ev.s.recordApplication(application.site, fn, application.via);
  }
  const params = ev.s.fnParamSymbols.get(id) ?? [];
  argVals.forEach((argVal, param) => {
    ev.s.addParamActual(id, param, argVal);
    const psym = params[param];
    if (psym !== undefined && argVal.fns.size > 0) {
      const fnsOnly = emptyValue();
      for (const fn of argVal.fns) fnsOnly.fns.add(fn);
      ev.s.bindSymbol(psym, fnsOnly);
    }
    const actualLive = argPlaces?.[param];
    if (psym !== undefined && actualLive !== undefined) {
      const paramSlot = ev.s.env.get(psym);
      if (
        paramSlot !== undefined &&
        paramSlot !== actualLive &&
        mergeHeapEffects(actualLive, paramSlot, id, param, argVals)
      ) {
        ev.s.changed = true;
      }
    }
  });
}

function mergeHeapEffects(
  target: AbstractValue,
  source: AbstractValue,
  fnId: number,
  selfParam: number,
  argVals: AbstractValue[],
): boolean {
  let changed = false;
  for (const occ of source.occs.values()) changed = addOcc(target, occ) || changed;
  for (const ph of source.phs.values()) {
    if (ph.fnId !== fnId) {
      changed = addPlaceholder(target, ph) || changed;
      continue;
    }
    if (ph.param === selfParam) continue;
    if (ph.rest === true) {
      for (let i = ph.param; i < argVals.length; i += 1) {
        const restActual = argVals[i];
        if (restActual !== undefined) changed = mergeInto(target, collapse(restActual)) || changed;
      }
      continue;
    }
    const actual = argVals[ph.param];
    if (actual !== undefined) changed = mergeInto(target, collapse(actual)) || changed;
  }
  for (const fn of source.fns) {
    if (!target.fns.has(fn)) {
      target.fns.add(fn);
      changed = true;
    }
  }
  for (const [key, field] of source.fields) {
    let slot = target.fields.get(key);
    if (slot === undefined) {
      slot = emptyValue();
      target.fields.set(key, slot);
    }
    changed = mergeInto(slot, field) || changed;
  }
  if (source.bound !== undefined) changed = mergeBound(target, source.bound, 0) || changed;
  return changed;
}

/** The callee's return summary with this call's actual arguments substituted in. */
export function substitute(
  summary: AbstractValue,
  fnId: number,
  argVals: AbstractValue[],
  clear: boolean,
  depth = 0,
): AbstractValue {
  const out = emptyValue();
  for (const occ of summary.occs.values()) {
    addOcc(out, { exact: clear ? false : occ.exact, port: occ.port, site: occ.site });
  }
  for (const ph of summary.phs.values()) {
    if (ph.fnId !== fnId) {
      addPlaceholder(out, ph);
      continue;
    }
    if (ph.rest === true) {
      for (let i = ph.param; i < argVals.length; i += 1) {
        const restActual = argVals[i];
        if (restActual !== undefined) mergeInto(out, clear ? clearExact(restActual) : restActual);
      }
      continue;
    }
    const actual = argVals[ph.param];
    if (actual !== undefined) mergeInto(out, clear ? clearExact(actual) : actual);
  }
  for (const fn of summary.fns) out.fns.add(fn);
  if (depth >= VALUE_DEPTH_CAP) {
    for (const field of summary.fields.values()) collapseInto(out, field);
    for (const el of summary.bound ?? []) collapseInto(out, el);
    return out;
  }
  if (summary.bound !== undefined) {
    out.bound = summary.bound.map((el) => substitute(el, fnId, argVals, clear, depth + 1));
  }
  for (const [key, field] of summary.fields)
    out.fields.set(key, substitute(field, fnId, argVals, clear, depth + 1));
  return out;
}
