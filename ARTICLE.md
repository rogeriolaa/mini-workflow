# Every Business Application Eventually Becomes a Workflow Engine

### It starts with a status field. Then approvals, permissions, conditional transitions—and suddenly you're building a state machine without calling it one.

---

Most business applications start innocently enough.

A user submits a request. Someone reviews it. Someone approves it. The request gets processed.

You create a table:

```ts
interface Request {
  id: string;
  title: string;
  status: "pending" | "approved" | "rejected";
}
```

You add a few buttons:

```ts
if (request.status === "pending") {
  showApproveButton();
  showRejectButton();
}
```

It works.

Then the business comes back with a new requirement:

"Actually, requests over $10,000 need a director's approval."

You add another condition.

A week later:

"Requests from the Finance department need a second approval."

Another condition.

Then the requirements keep coming:

- The requester must not approve their own request.
- Some requests need legal review.
- A request can be sent back for corrections.
- Rejecting a request requires a written reason.
- Users should only see requests they are allowed to access.
- Administrators need to adjust the process without waiting for a deployment.

Your `status` field is still there.

But your application has become something else.

**You've built a workflow engine. You just haven't extracted it yet.**

This doesn't happen to every business application. A simple inventory screen or customer directory may remain CRUD forever. But when an application starts coordinating people, decisions, approvals, and handoffs, workflow logic tends to grow around the data.

It rarely arrives as a big architectural decision. It grows organically, one `if` statement at a time, until the application is full of implicit state machines.

Let's look at how that happens, why it becomes painful, and how a small, zero-dependency TypeScript engine can turn that scattered logic into a first-class concept.

---

## 1. The status field is a trap

With three states—`pending`, `approved`, and `rejected`—a service method is clean and obvious:

```ts
async function approveRequest(id: string) {
  const request = await repository.findById(id);

  if (request.status !== "pending") {
    throw new Error("Invalid status");
  }

  request.status = "approved";
  await repository.save(request);
}
```

Then the first real-world rule arrives: a manager can approve a request, but only if they belong to the same department and didn't create the request themselves.

```ts
async function approveRequest(id: string, user: User) {
  const request = await repository.findById(id);

  if (request.status !== "pending") {
    throw new Error("Invalid status");
  }

  if (user.department !== request.department) {
    throw new Error("Unauthorized");
  }

  if (user.id === request.createdBy) {
    throw new Error("Cannot approve own request");
  }

  request.status = "approved";
  await repository.save(request);
}
```

Still manageable.

Now fast-forward six months: ten states, fifteen transitions, five roles, and a dozen conditional rules.

Where does all that logic live? In the service layer? In controllers? In frontend button visibility? In database triggers?

In many applications, the answer is **everywhere**. And once the same business process is split across four layers, every change becomes a game of whack-a-mole.

The problem isn't that `if` statements are inherently bad. The problem is that the rules describing one process no longer have one obvious home.

---

## 2. CRUD hides state machines—and the pain is in the transitions

Developers describe business applications in terms of CRUD: create, read, update, delete.

Business users don't think in CRUD. They think in processes.

A purchase request isn't just a row you `PATCH`. It moves through a lifecycle—with states, transitions, conditions, actors, and required inputs. The same is true for a loan application, an insurance claim, an employee onboarding flow, or a support ticket.

The entities change. The workflow mechanics often don't.

And here's the part that catches teams off guard:

**The complexity isn't in the states. It's in the transitions.**

Consider a purchase request that starts in `draft` and moves to `manager-review`:

- If the amount is within the manager's approval limit, they can approve it directly.
- If it exceeds their limit, they must escalate it to `director-review`.
- A manager can reject it—with a mandatory written reason.
- The director can approve it or return it to the requester for corrections.
- Resubmitting a returned request sends it through review again.

```mermaid
flowchart TD
    Draft["Draft"] -->|Submit| ManagerReview["Manager Review"]
    ManagerReview -->|"<= approval limit"| Approved["Approved"]
    ManagerReview -->|"> approval limit"| DirectorReview["Director Review"]
    ManagerReview -->|"Reject (reason)"| Rejected["Rejected"]
    DirectorReview -->|Approve| Approved
    DirectorReview -->|"Return (reason)"| Returned["Returned for Corrections"]
    Returned -->|Resubmit| ManagerReview
```

The states are easy to list. The rules governing movement between them are where the complexity lives.

When the business asks to insert a Legal Review step next month, or give Finance a different approval threshold, hardcoding those transitions into service methods gets expensive fast.

The problem isn't simply that your code is messy. Your application has a **process definition**, and that definition is scattered across your codebase.

---

## 3. What if the workflow were data instead of code?

This is where the architectural shift happens.

Instead of hardcoding the process, describe it as data. Your first instinct in TypeScript might look like this:

```ts
{
  id: "manager-approve",
  from: "manager-review",
  to: "approved",
  name: "Approve",
  allowedRoles: ["manager"],
  condition: (ctx) => ctx.amount <= ctx.managerApprovalLimit,
}
```

That's already cleaner than scattered `if` statements. The application no longer needs to understand purchase approvals—only how to run a workflow.

**But there's a catch.**

The moment you want to store workflow definitions in a database, version them, or let an administrator edit them in a UI, JavaScript functions become a problem. You can't safely serialize a closure to JSON, and you definitely shouldn't `eval()` user-supplied code on your backend.

Instead, represent conditions as declarative data with a small, controlled set of operators:

```ts
export type Primitive = string | number | boolean;
export type Operand = Primitive | Primitive[] | { ref: string };

export interface RuleCondition {
  field: string;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in";
  value: Operand;
}

export type Condition =
  | RuleCondition
  | { and: Condition[] }
  | { or: Condition[] };
```

With that in place, a workflow definition can be a pure, JSON-serializable object:

```ts
export const purchaseApprovalV1 = {
  id: "purchase-approval",
  name: "Purchase Approval",
  visibility: ["requester", "participants", "authorized-actors"],
  states: [
    { id: "draft", name: "Draft", type: "initial" },
    { id: "manager-review", name: "Manager Review", type: "intermediate" },
    { id: "director-review", name: "Director Review", type: "intermediate" },
    { id: "returned", name: "Returned for Corrections", type: "intermediate" },
    { id: "approved", name: "Approved", type: "final" },
    { id: "rejected", name: "Rejected", type: "final" },
  ],
  transitions: [
    {
      id: "manager-approve",
      from: "manager-review",
      to: "approved",
      name: "Approve",
      allowedRoles: ["manager"],
      condition: {
        and: [
          { field: "actor.id", op: "neq", value: { ref: "instance.createdBy" } },
          { field: "actor.department", op: "eq", value: { ref: "instance.department" } },
          { field: "data.amount", op: "lte", value: { ref: "actor.approvalLimit" } },
        ],
      },
    },
    {
      id: "escalate",
      from: "manager-review",
      to: "director-review",
      name: "Escalate to Director",
      allowedRoles: ["manager"],
      condition: {
        and: [
          { field: "actor.id", op: "neq", value: { ref: "instance.createdBy" } },
          { field: "actor.department", op: "eq", value: { ref: "instance.department" } },
          { field: "data.amount", op: "gt", value: { ref: "actor.approvalLimit" } },
        ],
      },
    },
    {
      id: "manager-reject",
      from: "manager-review",
      to: "rejected",
      name: "Reject",
      allowedRoles: ["manager"],
      condition: {
        and: [
          { field: "actor.id", op: "neq", value: { ref: "instance.createdBy" } },
          { field: "actor.department", op: "eq", value: { ref: "instance.department" } },
        ],
      },
      form: {
        fields: [{ name: "reason", type: "textarea", required: true }],
      },
    },
  ],
};
```

This is an abbreviated example: the complete repository includes the `submit`, `director`, and `resubmit` transitions as well.

No `eval()`. No arbitrary code execution. A carefully constrained path resolver can prevent traversal into prototype properties such as `constructor` or `__proto__`. Definitions can be validated before publication, stored as JSON, compared across versions, and evaluated by a small rule interpreter.

There is an important boundary here: **declarative conditions are not a replacement for authorization.** They describe process rules. The backend must still establish the actor's identity, enforce access to the instance, and decide which data the actor is allowed to read or change. Never trust a client-supplied actor or role.

---

## 4. A workflow engine is more than a state machine

At this point, a reasonable question comes up:

*"Why not just use XState, Temporal, or Camunda?"*

They're all valuable tools, but they operate at different levels and come with different trade-offs.

| Tool | A good fit for | Considerations for this use case |
|---|---|---|
| **XState** | Modeling statecharts and state-driven application behavior | You still need to design persistence, business authorization, record visibility, forms, and audit integration. |
| **Temporal** | Durable execution of long-running, distributed workflows | Its programming model and operational infrastructure may be more than a CRUD-oriented business application needs. |
| **Camunda / BPMN** | Business process modeling and enterprise orchestration | Powerful process capabilities, with a larger platform and modeling footprint to operate. |
| **A domain workflow engine** | Human-driven business records moving through approvals | You own the domain model, persistence integration, operational guarantees, and maintenance. |

This isn't a claim that the established tools cannot support authorization, human tasks, persistence, or audit trails. They can, often through their own extension points and surrounding architecture.

The question is whether you need a general-purpose orchestration platform—or a small domain component that gives ordinary business records an explicit lifecycle.

A state machine handles states and transitions. A business workflow engine also has to account for four practical realities:

1. **Authorization:** Not every user can execute every transition. Rules may depend on roles, department membership, ownership, and approval limits. These checks must be enforced on the backend.
2. **Transition forms:** Rejecting a request may require a reason. The form schema belongs on the transition definition so the frontend can render it and the backend can validate it.
3. **Visibility:** Who is allowed to see a request? Reading a record is different from acting on it. A user may be allowed to view a request without being allowed to approve it.
4. **Concurrency and auditability:** Two managers clicking "Approve" at the same time must not corrupt state, and every successful transition should leave an auditable record of who did what, when, and with what input.

Those requirements are not unique to a workflow engine. They're the domain concerns that appear once a business process becomes important enough to deserve an explicit model.

---

## 5. The frontend should not own the workflow

One of the most common sources of bugs in business applications is implementing workflow rules independently in the frontend and backend.

The frontend checks:

```ts
if (status === "manager-review" && user.role === "manager") {
  showApproveButton();
}
```

The backend checks the same rules—plus `amount <= approvalLimit`, which the frontend forgot to update last sprint.

Now the two layers disagree. Users click buttons that fail with 403s, or valid actions never appear in the UI.

Flip the model:

**The backend owns the process. The frontend renders what the backend exposes.**

When the frontend fetches a request, the engine returns an `InstanceView` containing the transitions available to that specific actor at that moment:

```json
{
  "instance": {
    "id": "9f8c...",
    "currentState": "manager-review",
    "revision": 2
  },
  "availableTransitions": [
    {
      "id": "escalate",
      "name": "Escalate to Director",
      "to": "director-review",
      "requiresForm": false
    },
    {
      "id": "manager-reject",
      "name": "Reject",
      "to": "rejected",
      "requiresForm": true,
      "form": {
        "fields": [
          { "name": "reason", "type": "textarea", "required": true }
        ]
      }
    }
  ]
}
```

The UI doesn't need to know that Bob's approval limit is $10,000 or that the request is $15,000. It renders the actions the backend returned.

But **action discovery is a convenience, not a security boundary.** A client can modify requests, replay old payloads, or call an endpoint directly. When an action is submitted, the backend must load the current instance and workflow version, re-check authorization (and visibility where applicable), re-evaluate conditions, validate the form, and verify concurrency.

The frontend can guide the user. It cannot grant permission.

---

## 6. Versioning: the problem that appears later

Once workflows are data—and especially once administrators can edit them—a harder question shows up:

**What happens when a workflow changes while requests are already in flight?**

Suppose `purchaseApprovalV1` moves a request from Manager Review to Director Review and then to Approved.

An administrator publishes `purchaseApprovalV2`, inserting a mandatory Legal Review step before final approval.

What should happen to a request currently sitting in Director Review?

The safest default for this kind of system is **immutable, versioned definitions**:

- Publishing a change creates a new version (`v2`). Version `v1` is never mutated.
- Every workflow instance is pinned to the version it was created under.
- New requests automatically start on the latest published version.
- In-flight requests continue on their original version unless an explicit migration is performed.

```ts
export interface WorkflowInstance<
  TData extends Record<string, unknown> = Record<string, unknown>
> {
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
```

This policy makes the behavior predictable. Publishing a new definition doesn't silently change the rules halfway through an existing request.

Migration is a separate business operation. It needs explicit mapping and validation: what happens if the current state no longer exists? Are the new required fields present? Does the new version introduce an approval that the old request never received? A migration should be auditable, not an accidental side effect of publishing.

Months later, when an auditor asks why a request bypassed Legal Review, the answer is available in the record: it ran on `v1`, which did not contain that step.

---

## 7. What we built: a minimal TypeScript workflow engine

To prove this doesn't require a massive framework, I built **[mini-workflow](https://github.com/rogeriolaa/mini-workflow)**—a zero-dependency TypeScript engine with roughly 340 lines in the engine itself, or about 520 lines including types and the declarative condition evaluator.

It exposes four main operations:

- `publishDefinition(def)` — validates states, transitions, and final-state invariants, then publishes an immutable version.
- `startInstance(workflowId, actor, data)` — pins the latest version and starts at the initial state.
- `getInstanceView(instanceId, actor)` — enforces visibility rules and computes `availableTransitions`.
- `executeTransition(instanceId, transitionId, actor, { expectedRevision, formData })` — executes a transition through a predictable pipeline.

The core of that pipeline looks like this:

```ts
// 1. Check optimistic concurrency
if (instance.revision !== options.expectedRevision) {
  throw new WorkflowError("CONCURRENCY_CONFLICT", "...");
}

// 2. Find a transition from the current state
const transition = definition.transitions.find(
  (t) => t.id === transitionId && t.from === instance.currentState
);
if (!transition) {
  throw new WorkflowError("INVALID_TRANSITION", "...");
}

// 3. Authorize the actor and evaluate declarative conditions
if (!this.canExecuteTransition(transition, instance, actor)) {
  throw new WorkflowError("UNAUTHORIZED", "...");
}

// 4. Validate the transition form payload
if (transition.form) {
  this.validateForm(transition.form, options.formData);
}

// 5. Apply the state change and append an audit record
instance.currentState = transition.to;
instance.revision += 1;
instance.history.push(auditEntry);
```

The ordering matters. A transition is not just a status update. It is a command that must be validated against the current version of the process, the current state of the instance, the actor's permissions, the required input, and the expected revision.

Here's a simplified version of the end-to-end scenario from `src/demo.ts`:

```ts
type PurchaseData = { title: string; amount: number };

const engine = new WorkflowEngine();

const alice: Actor = {
  id: "alice",
  roles: ["requester"],
  department: "engineering",
};
const bob: Actor = {
  id: "bob",
  roles: ["manager"],
  department: "engineering",
  approvalLimit: 10_000,
};
const carol: Actor = {
  id: "carol",
  roles: ["manager"],
  department: "finance",
  approvalLimit: 10_000,
};
const diana: Actor = {
  id: "diana",
  roles: ["director"],
  department: "executive",
};

// Publish v1 and start a $15,000 request
engine.publishDefinition(purchaseApprovalV1);

let request = engine.startInstance<PurchaseData>(
  "purchase-approval",
  alice,
  { title: "GPU Cluster Upgrade", amount: 15_000 }
);

// Alice submits
({ instance: request } = engine.executeTransition<PurchaseData>(
  request.id,
  "submit",
  alice,
  { expectedRevision: request.revision }
));

// Ask what Bob can do
const bobView = engine.getInstanceView<PurchaseData>(request.id, bob);
// bobView.availableTransitions.map((t) => t.id) -> ["escalate", "manager-reject"]
```

Running `npm run demo` exercises action discovery, department visibility, form validation, optimistic concurrency, version publishing, and audit logging.

The demo output includes results like these:

```text
Published purchase-approval v1

Available transitions for Bob ($15k request, $10k limit):
[ 'escalate (form: false)', 'manager-reject (form: true)' ]

Can Carol (Finance) view Alice's request? false

Form validation caught [VALIDATION_ERROR]: Field "reason" is required.

Concurrency guard caught [CONCURRENCY_CONFLICT]: Instance "..." was modified by another user (expected revision 2, actual 3).

Published purchase-approval v2
Diana's actions on v1 request: [ 'director-approve', 'director-return' ]
New request pinned to version: v2

Audit History for Alice's Request:
  [2026-12-19T19:47:06.597Z] alice: draft --(submit)--> manager-review
  [2026-12-19T19:47:06.599Z] bob: manager-review --(escalate)--> director-review
  [2026-12-19T19:47:06.599Z] diana: director-review --(director-approve)--> approved
```

Notice what didn't require a separate `if (status === ...)` in application code: Bob never saw the `manager-approve` option because the declarative condition evaluated `15_000 <= 10_000` as `false`. Carol from Finance could not view Alice's request. A stale browser tab was rejected by the revision check. And publishing `v2` did not silently change Diana's approval process for Alice's existing `v1` request.

### What this demo does—and doesn't—prove

The engine uses in-memory `Map`s to keep the example dependency-free and focused on the workflow model. That makes it useful for demonstrating the contract, but it is not a production persistence layer.

In a SQL-backed implementation, the state update and audit insert must happen in one database transaction. Optimistic concurrency can be enforced with a conditional update:

```sql
UPDATE workflow_instances
SET current_state = $1, revision = revision + 1
WHERE id = $2 AND revision = $3;
```

If no row is updated, the caller used a stale revision and the operation should fail with a concurrency conflict. The audit entry must be inserted in the same transaction; otherwise, the state could change without a corresponding audit record, or vice versa.

A production integration should also consider idempotency for retried requests, database constraints, durable event delivery if events are emitted, authorization at the data-access boundary, and operational monitoring. Those are integration responsibilities, not things an in-memory demo can guarantee.

The repository is an experiment in making workflow behavior explicit—not a claim that a few hundred lines replace a full orchestration platform.

---

## 8. The trade-off: when is this overkill?

If business applications often grow workflow behavior, should every app start with a workflow engine on day one?

No.

Abstractions have a cost, and a generic engine is the wrong tool for a simple problem.

A practical rule of thumb:

- **Keep a `status` field** if you have a handful of states, one or two roles, and transitions that rarely change. Hardcoding the behavior is simpler, easier to read, and easier to debug.
- **Consider extracting a workflow engine** when several of these begin to appear:
  - Multi-role approvals with conditional routing.
  - Visibility rules that depend on workflow state, ownership, or department.
  - Mandatory audit trails for compliance or debugging.
  - Business stakeholders asking to change process rules without a code deployment.
  - Multiple modules or applications re-implementing the same approval mechanics.
  - Requests that remain open while workflow definitions evolve.

Don't build a universal framework because you might need one someday. Extract the concept when the process has become important enough—and complicated enough—that it deserves a single, explicit model.

---

## Conclusion: CRUD is the interface. The workflow is the behavior.

We've spent decades modeling business software around database tables and CRUD endpoints.

The data matters. But in many serious business applications, the behavior lives in how that data moves through states, who is allowed to move it, what conditions must hold, and what happens next.

When that logic starts leaking across controllers, services, frontend components, and database triggers, stop treating it as incidental application code. Make the workflow a first-class concept.

**We don't always set out to build workflow engines. We often grow them accidentally inside our business applications.**

Perhaps it's time to recognize them—and build them deliberately.

---

*If your application has 15 statuses, 30 conditional transitions, role-based permissions, and an audit trail, are you still building a CRUD application? Or are you just refusing to admit you've built a workflow engine?*

Repository: [github.com/rogeriolaa/mini-workflow](https://github.com/rogeriolaa/mini-workflow)
