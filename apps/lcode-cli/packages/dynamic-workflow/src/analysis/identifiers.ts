import ts from "typescript";
import {
  addPlaceholder,
  cloneValue,
  emptyValue,
  isNonArrowFunctionLike,
  type AbstractValue,
} from "./domain.js";
import { classNodeOfSymbol } from "./classes.js";
import type { Evaluator } from "./taint.js";

// 格式展开触发行数上限；标识符解析沿用同一 Evaluator 和 TaintState。
export function evalIdentifier(ev: Evaluator, node: ts.Identifier): AbstractValue {
  const sym = ev.checker.getSymbolAtLocation(node);
  if (sym === undefined) return argumentsValue(ev, node) ?? emptyValue();
  // A class-name reference reads the class's shared instance (static access conflates
  // with instance access — `C.staticProp` and `this.prop` hit the one instance value).
  const cls = classNodeOfSymbol(ev, sym);
  if (cls !== undefined) return cloneValue(ev.s.instanceOf(cls));
  const slot = ev.s.env.get(sym);
  if (slot !== undefined) return cloneValue(slot);
  // Unbound identifier: the implicit `arguments` object of the enclosing (non-arrow)
  // function resolves to a rest-like placeholder over ALL its actuals; everything else
  // is empty.
  return argumentsValue(ev, node) ?? emptyValue();
}

/**
 * The implicit `arguments` object as a rest-like placeholder gathering every actual of
 * the nearest enclosing NON-arrow function (param index 0, rest). `arguments[i]` then
 * reads a field of it → collapse keeps the placeholder → emission expands it to all
 * recorded actuals (a sound over-approximation: `arguments[0]` yields the whole list).
 * Arrow functions have no own `arguments`, so the ancestor walk skips them and binds the
 * enclosing function's — matching JS's lexical `arguments`. Previously `arguments`
 * resolved to the lib symbol with no env slot, so `arguments[0]` dropped every
 * actual's taint.
 */
function argumentsValue(ev: Evaluator, node: ts.Identifier): AbstractValue | undefined {
  if (node.text !== "arguments") return undefined;
  const fn = ts.findAncestor(node, (a) => isNonArrowFunctionLike(a));
  const id = fn === undefined ? undefined : ev.s.fnId.get(fn);
  if (id === undefined) return undefined;
  const val = emptyValue();
  addPlaceholder(val, { fnId: id, param: 0, rest: true });
  return val;
}
