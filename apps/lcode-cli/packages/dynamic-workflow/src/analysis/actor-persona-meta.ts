import ts from "typescript";
import { WORKFLOW_ACTOR_ROLES, type WorkflowActorRole } from "../engine/actor-model-provenance.js";
import { literalText, resolveSymbol } from "./sites-labels.js";
import type { StaticActorPersonaMeta, StaticActorScriptModel } from "./types.js";

const VALID_ROLES = new Set<string>(WORKFLOW_ACTOR_ROLES);

function unwrapExpression(expr: ts.Expression | undefined): ts.Expression | undefined {
  let current = expr;
  while (current !== undefined) {
    if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

function resolveObjectLiteral(
  expr: ts.Expression | undefined,
  checker?: ts.TypeChecker,
): ts.ObjectLiteralExpression | undefined {
  const unwrapped = unwrapExpression(expr);
  if (unwrapped === undefined) return undefined;
  if (ts.isObjectLiteralExpression(unwrapped)) return unwrapped;
  if (ts.isIdentifier(unwrapped) && checker !== undefined) {
    const symbol = resolveSymbol(unwrapped, checker);
    const decl = symbol?.valueDeclaration;
    if (
      decl !== undefined &&
      ts.isVariableDeclaration(decl) &&
      (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const) !== 0
    ) {
      const init = unwrapExpression(decl.initializer);
      if (init !== undefined && ts.isObjectLiteralExpression(init)) return init;
    }
  }
  return undefined;
}

function findPropertyValue(
  obj: ts.ObjectLiteralExpression,
  propName: string,
): ts.Expression | undefined {
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const name = ts.isIdentifier(prop.name)
      ? prop.name.text
      : ts.isStringLiteralLike(prop.name)
        ? prop.name.text
        : undefined;
    if (name === propName) return unwrapExpression(prop.initializer);
  }
  return undefined;
}

function nonEmptyLiteralString(expr: ts.Expression | undefined): string | undefined {
  const raw = literalText(expr);
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function literalBoolean(expr: ts.Expression | undefined): boolean | undefined {
  if (expr === undefined) return undefined;
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

function extractScriptModel(
  expr: ts.Expression | undefined,
  checker?: ts.TypeChecker,
): StaticActorScriptModel | undefined {
  const modelObj = resolveObjectLiteral(expr, checker);
  if (modelObj === undefined) return undefined;
  const providerId = nonEmptyLiteralString(findPropertyValue(modelObj, "providerId"));
  const modelId = nonEmptyLiteralString(findPropertyValue(modelObj, "modelId"));
  if (providerId === undefined || modelId === undefined) return undefined;

  const optionsObj = resolveObjectLiteral(findPropertyValue(modelObj, "options"), checker);
  const reasoningLevel =
    optionsObj === undefined
      ? undefined
      : nonEmptyLiteralString(findPropertyValue(optionsObj, "reasoningLevel"));
  const speed =
    optionsObj === undefined
      ? undefined
      : nonEmptyLiteralString(findPropertyValue(optionsObj, "speed"));

  return {
    providerId,
    modelId,
    ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
    ...(speed === undefined ? {} : { speed }),
  };
}

/**
 * 从 `agent(name, persona)` 调用站点静态提取字面量角色、只读策略、Profile 与脚本模型。
 * 动态表达式不做猜测，保持缺席，确保审批窗与开窗前预检看到的都是作者明确写下的静态事实。
 */
export function extractActorPersonaMeta(
  call: ts.CallExpression,
  checker?: ts.TypeChecker,
): StaticActorPersonaMeta {
  const personaObj = resolveObjectLiteral(call.arguments[1], checker);
  if (personaObj === undefined) return {};

  const profile = nonEmptyLiteralString(findPropertyValue(personaObj, "profile"));
  const rawRole = nonEmptyLiteralString(findPropertyValue(personaObj, "role"));
  const role = rawRole !== undefined && VALID_ROLES.has(rawRole) ? (rawRole as WorkflowActorRole) : undefined;
  const readOnly = literalBoolean(findPropertyValue(personaObj, "readOnly"));
  const scriptModel = extractScriptModel(findPropertyValue(personaObj, "model"), checker);

  return {
    ...(profile === undefined ? {} : { profile }),
    ...(role === undefined ? {} : { role }),
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(scriptModel === undefined ? {} : { scriptModel }),
  };
}
