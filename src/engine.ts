import { randomUUID } from "node:crypto";
import { evaluateCondition } from "./evaluator.ts";
import {
  WorkflowError,
  type Actor,
  type AuditEntry,
  type AvailableTransition,
  type InstanceView,
  type TransitionForm,
  type WorkflowDefinition,
  type WorkflowInstance,
  type WorkflowState,
  type WorkflowTransition,
} from "./types.ts";

export interface ExecuteTransitionOptions {
  expectedRevision: number;
  formData?: Record<string, unknown>;
}

export class WorkflowEngine {
  private definitions = new Map<string, WorkflowDefinition[]>();
  private instances = new Map<string, WorkflowInstance>();

  /**
   * Publishes an immutable new version of a workflow definition.
   * Existing instances stay pinned to the version they started on.
   */
  publishDefinition(
    input: Omit<WorkflowDefinition, "version">
  ): WorkflowDefinition {
    if (!input.id.trim()) {
      throw new WorkflowError("INVALID_DEFINITION", "Workflow id must not be empty.");
    }

    const statesById = new Map<string, WorkflowState>();
    for (const state of input.states) {
      if (statesById.has(state.id)) {
        throw new WorkflowError(
          "INVALID_DEFINITION",
          `Workflow "${input.id}" contains duplicate state id "${state.id}".`
        );
      }
      statesById.set(state.id, state);
    }

    const initialStates = input.states.filter((s) => s.type === "initial");
    if (initialStates.length !== 1) {
      throw new WorkflowError(
        "INVALID_DEFINITION",
        `Workflow "${input.id}" must have exactly one initial state.`
      );
    }

    const seenTransitions = new Set<string>();
    for (const t of input.transitions) {
      const fromState = statesById.get(t.from);
      const toState = statesById.get(t.to);

      if (!fromState || !toState) {
        throw new WorkflowError(
          "INVALID_DEFINITION",
          `Transition "${t.id}" references an unknown state ("${t.from}" -> "${t.to}").`
        );
      }

      if (fromState.type === "final") {
        throw new WorkflowError(
          "INVALID_DEFINITION",
          `Transition "${t.id}" cannot originate from final state "${t.from}".`
        );
      }

      const key = `${t.from}:${t.id}`;
      if (seenTransitions.has(key)) {
        throw new WorkflowError(
          "INVALID_DEFINITION",
          `Duplicate transition "${t.id}" from state "${t.from}".`
        );
      }
      seenTransitions.add(key);
    }

    const versions = this.definitions.get(input.id) ?? [];
    const nextVersion = versions.length + 1;
    const definition: WorkflowDefinition = structuredClone({
      ...input,
      version: nextVersion,
    });

    versions.push(definition);
    this.definitions.set(input.id, versions);
    return structuredClone(definition);
  }

  getDefinition(workflowId: string, version?: number): WorkflowDefinition {
    return structuredClone(this.getRawDefinition(workflowId, version));
  }

  startInstance<TData extends Record<string, unknown>>(
    workflowId: string,
    actor: Actor,
    data: TData
  ): WorkflowInstance<TData> {
    const definition = this.getRawDefinition(workflowId);
    const initialState = definition.states.find((s) => s.type === "initial")!;

    const instance: WorkflowInstance<TData> = {
      id: randomUUID(),
      workflowId: definition.id,
      workflowVersion: definition.version,
      currentState: initialState.id,
      revision: 1,
      createdBy: actor.id,
      department: actor.department,
      participants: [actor.id],
      data: structuredClone(data),
      history: [],
    };

    this.instances.set(instance.id, instance);
    return structuredClone(instance);
  }

  canView(instanceId: string, actor: Actor): boolean {
    const instance = this.getRawInstance(instanceId);
    const definition = this.getRawDefinition(instance.workflowId, instance.workflowVersion);
    return this.canViewInstance(instance, definition, actor);
  }

  /**
   * Returns the instance along with the exact transitions the actor can execute right now.
   * The frontend renders these directly instead of duplicating business rules.
   */
  getInstanceView<TData extends Record<string, unknown> = Record<string, unknown>>(
    instanceId: string,
    actor: Actor
  ): InstanceView<TData> {
    const instance = this.getRawInstance(instanceId);
    const definition = this.getRawDefinition(instance.workflowId, instance.workflowVersion);
    const availableTransitions = this.computeAvailableTransitions(instance, definition, actor);

    if (!this.canViewInstance(instance, definition, actor, availableTransitions)) {
      throw new WorkflowError(
        "UNAUTHORIZED",
        `Actor "${actor.id}" is not allowed to view instance "${instanceId}".`
      );
    }

    return {
      instance: structuredClone(instance) as WorkflowInstance<TData>,
      availableTransitions,
    };
  }

  executeTransition<TData extends Record<string, unknown> = Record<string, unknown>>(
    instanceId: string,
    transitionId: string,
    actor: Actor,
    options: ExecuteTransitionOptions
  ): { instance: WorkflowInstance<TData>; auditEntry: AuditEntry } {
    const instance = this.getRawInstance(instanceId);
    const definition = this.getRawDefinition(instance.workflowId, instance.workflowVersion);

    // 1. Optimistic concurrency check
    if (instance.revision !== options.expectedRevision) {
      throw new WorkflowError(
        "CONCURRENCY_CONFLICT",
        `Instance "${instanceId}" was modified by another user (expected revision ${options.expectedRevision}, actual ${instance.revision}).`
      );
    }

    // 2. Locate valid transition from current state
    const transition = definition.transitions.find(
      (t) => t.id === transitionId && t.from === instance.currentState
    );
    if (!transition) {
      throw new WorkflowError(
        "INVALID_TRANSITION",
        `Transition "${transitionId}" is not valid from state "${instance.currentState}".`
      );
    }

    // 3. Authorize actor + evaluate declarative conditions
    if (!this.canExecuteTransition(transition, instance, actor)) {
      throw new WorkflowError(
        "UNAUTHORIZED",
        `Actor "${actor.id}" is not authorized to execute "${transitionId}".`
      );
    }

    // 4. Validate transition form payload if required
    if (transition.form) {
      this.validateForm(transition.form, options.formData);
    }

    // 5. Apply state change + append immutable audit record
    const auditEntry: AuditEntry = {
      id: randomUUID(),
      fromState: instance.currentState,
      toState: transition.to,
      transitionId: transition.id,
      actorId: actor.id,
      timestamp: new Date().toISOString(),
      ...(options.formData ? { formData: structuredClone(options.formData) } : {}),
    };

    instance.currentState = transition.to;
    instance.revision += 1;
    if (!instance.participants.includes(actor.id)) {
      instance.participants.push(actor.id);
    }
    instance.history.push(auditEntry);

    return {
      instance: structuredClone(instance) as WorkflowInstance<TData>,
      auditEntry: structuredClone(auditEntry),
    };
  }

  private getRawDefinition(workflowId: string, version?: number): WorkflowDefinition {
    const versions = this.definitions.get(workflowId);
    if (!versions || versions.length === 0) {
      throw new WorkflowError("NOT_FOUND", `Workflow "${workflowId}" not found.`);
    }

    const def = version !== undefined ? versions[version - 1] : versions[versions.length - 1];
    if (!def) {
      throw new WorkflowError(
        "NOT_FOUND",
        `Workflow "${workflowId}" version ${version} not found.`
      );
    }
    return def;
  }

  private getRawInstance(instanceId: string): WorkflowInstance {
    const instance = this.instances.get(instanceId);
    if (!instance) {
      throw new WorkflowError("NOT_FOUND", `Instance "${instanceId}" not found.`);
    }
    return instance;
  }

  private canViewInstance(
    instance: WorkflowInstance,
    definition: WorkflowDefinition,
    actor: Actor,
    cachedTransitions?: AvailableTransition[]
  ): boolean {
    for (const rule of definition.visibility) {
      if (rule === "all") return true;
      if (rule === "requester" && instance.createdBy === actor.id) return true;
      if (rule === "participants" && instance.participants.includes(actor.id)) return true;
      if (rule === "same-department" && instance.department === actor.department) return true;
      if (rule === "authorized-actors") {
        const transitions =
          cachedTransitions ?? this.computeAvailableTransitions(instance, definition, actor);
        if (transitions.length > 0) return true;
      }
    }

    return false;
  }

  private canExecuteTransition(
    transition: WorkflowTransition,
    instance: WorkflowInstance,
    actor: Actor
  ): boolean {
    const hasRole = transition.allowedRoles.some((role) => actor.roles.includes(role));
    if (!hasRole) return false;

    return evaluateCondition(transition.condition, {
      data: instance.data,
      actor,
      instance,
    });
  }

  private computeAvailableTransitions(
    instance: WorkflowInstance,
    definition: WorkflowDefinition,
    actor: Actor
  ): AvailableTransition[] {
    return definition.transitions
      .filter(
        (t) =>
          t.from === instance.currentState &&
          this.canExecuteTransition(t, instance, actor)
      )
      .map((t) => ({
        id: t.id,
        name: t.name,
        to: t.to,
        requiresForm: Boolean(t.form),
        ...(t.form ? { form: structuredClone(t.form) } : {}),
      }));
  }

  private validateForm(
    form: TransitionForm,
    formData: Record<string, unknown> | undefined
  ): void {
    const data = formData ?? {};
    for (const field of form.fields) {
      const value = data[field.name];
      const isEmpty =
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim() === "");

      if (field.required && isEmpty) {
        throw new WorkflowError(
          "VALIDATION_ERROR",
          `Field "${field.name}" is required.`
        );
      }

      if (!isEmpty) {
        if (field.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
          throw new WorkflowError(
            "VALIDATION_ERROR",
            `Field "${field.name}" must be a finite number.`
          );
        }

        if ((field.type === "text" || field.type === "textarea") && typeof value !== "string") {
          throw new WorkflowError(
            "VALIDATION_ERROR",
            `Field "${field.name}" must be a string.`
          );
        }
      }
    }
  }
}
