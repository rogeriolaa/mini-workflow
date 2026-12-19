export type StateType = "initial" | "intermediate" | "final";

export interface WorkflowState {
  id: string;
  name: string;
  type: StateType;
}

export interface FormField {
  name: string;
  type: "text" | "textarea" | "number";
  required: boolean;
}

export interface TransitionForm {
  fields: FormField[];
}

export type Primitive = string | number | boolean;

export type Operand =
  | Primitive
  | Primitive[]
  | { ref: string };

export interface RuleCondition {
  field: string;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in";
  value: Operand;
}

export type Condition =
  | RuleCondition
  | { and: Condition[] }
  | { or: Condition[] };

export type VisibilityRule =
  | "all"
  | "requester"
  | "participants"
  | "same-department"
  | "authorized-actors";

export interface WorkflowTransition {
  id: string;
  from: string;
  to: string;
  name: string;
  allowedRoles: string[];
  condition?: Condition;
  form?: TransitionForm;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  version: number;
  states: WorkflowState[];
  transitions: WorkflowTransition[];
  visibility: VisibilityRule[];
}

export interface Actor {
  id: string;
  roles: string[];
  department: string;
  approvalLimit?: number;
}

export interface AuditEntry {
  id: string;
  fromState: string;
  toState: string;
  transitionId: string;
  actorId: string;
  timestamp: string;
  formData?: Record<string, unknown>;
}

export interface WorkflowInstance<TData extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  workflowId: string;
  workflowVersion: number;
  currentState: string;
  revision: number;
  createdBy: string;
  department: string;
  participants: string[];
  data: TData;
  history: AuditEntry[];
}

export interface AvailableTransition {
  id: string;
  name: string;
  to: string;
  requiresForm: boolean;
  form?: TransitionForm;
}

export interface InstanceView<TData extends Record<string, unknown> = Record<string, unknown>> {
  instance: WorkflowInstance<TData>;
  availableTransitions: AvailableTransition[];
}

export type WorkflowErrorCode =
  | "NOT_FOUND"
  | "INVALID_DEFINITION"
  | "UNAUTHORIZED"
  | "INVALID_TRANSITION"
  | "VALIDATION_ERROR"
  | "CONCURRENCY_CONFLICT";

export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode;

  constructor(code: WorkflowErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "WorkflowError";
  }
}
