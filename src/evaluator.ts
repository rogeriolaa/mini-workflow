import type { Actor, Condition, Operand, WorkflowInstance } from "./types.ts";

export interface EvaluationContext {
  data: Record<string, unknown>;
  actor: Actor;
  instance: WorkflowInstance;
}

function resolvePath(root: unknown, path: string): unknown {
  if (!path) return undefined;

  return path.split(".").reduce<unknown>((current, key) => {
    if (current !== null && typeof current === "object" && Object.hasOwn(current, key)) {
      return (current as Record<string, unknown>)[key];
    }
    return undefined;
  }, root);
}

function resolveOperand(operand: Operand, ctx: EvaluationContext): unknown {
  if (typeof operand === "object" && operand !== null && "ref" in operand) {
    return resolvePath(ctx, operand.ref);
  }
  return operand;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function evaluateCondition(
  condition: Condition | undefined,
  ctx: EvaluationContext
): boolean {
  if (!condition) return true;

  if ("and" in condition) {
    return condition.and.every((sub) => evaluateCondition(sub, ctx));
  }

  if ("or" in condition) {
    return condition.or.some((sub) => evaluateCondition(sub, ctx));
  }

  const left = resolvePath(ctx, condition.field);
  const right = resolveOperand(condition.value, ctx);

  switch (condition.op) {
    case "eq":
      return left === right;
    case "neq":
      return left !== right;
    case "gt":
      return isFiniteNumber(left) && isFiniteNumber(right) && left > right;
    case "gte":
      return isFiniteNumber(left) && isFiniteNumber(right) && left >= right;
    case "lt":
      return isFiniteNumber(left) && isFiniteNumber(right) && left < right;
    case "lte":
      return isFiniteNumber(left) && isFiniteNumber(right) && left <= right;
    case "in":
      return Array.isArray(right) && right.includes(left);
  }
}
