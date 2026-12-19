# Every Business Application Eventually Becomes a Workflow Engine

### It starts with a status field. Then approvals, permissions, conditional transitions, and suddenly you're building a state machine without calling it one.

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

Then the business comes back with a new requirement.

"Actually, requests over $10,000 need a director's approval."

You add another condition.

A week later:

"Requests from the Finance department need a second approval."

Another condition.

Then:

- The requester must not approve their own request.
- Some requests need legal review.
- A request can be sent back for corrections.
- Rejecting a request requires a written reason.
- Users should only see requests they are allowed to access.
- Administrators need to adjust the process without waiting for a deployment.

Your `status` field is still there.

But your application has become something else.

**You've built a workflow engine. You just haven't extracted it yet.**

Workflow logic rarely arrives as a big architectural decision. It grows organically, one `if` statement at a time, until the application is full of implicit state machines.

Let's look at how this happens, why it becomes painful, and how a small, zero-dependency TypeScript engine can turn that scattered logic into a first-class concept.

---

## 1. The status field is a trap

With three states—`pending`, `approved`, `rejected`—a service method is clean and obvious:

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

In most applications, the answer is **everywhere**. And once the same business process is split across four layers, every change becomes a game of whack-a-mole.

---

## 2. CRUD hides state machines—and the pain is in the transitions

Developers describe business applications in terms of CRUD: create, read, update, delete.

Business users don't think in CRUD. They think in processes.

A purchase request isn't just a row you `PATCH`. It moves through a lifecycle—with states, transitions, conditions, actors, and required inputs. The same is true for a loan application, an insurance claim, an employee onboarding flow, or a support ticket. The entities change; the workflow mechanics barely do.

And here's the part that catches teams off guard: **the complexity isn't in the states. It's in the transitions.**

Consider a purchase request that starts in `draft`, goes to `manager-review`, and then branches:

- If the amount is within the manager's approval limit, they can approve it directly.
- If the amount exceeds their limit, they must escalate it to `director-review`.
- A manager can reject it—with a mandatory written reason.
- If the director returns it, it goes back to the requester for corrections—and resubmitting restarts the review.

```text
               ┌─────────────┐
               │    DRAFT    │
               └──────┬──────┘
                      │ Submit
                      ▼
            ┌──────────────────┐
     ┌─────▶│  MANAGER REVIEW  │─────┐
     │      └────┬────────┬────┘     │ Reject (reason)
     │           │        │          ▼
 Resubmit     <= limit  > limit   REJECTED
     │           │        │
     │           ▼        ▼
     │       APPROVED  DIRECTOR
     │                  REVIEW
     │                 ┌──┴──┐
     │                 │     │
     │              Approve Return (reason)
     │                 │     │
     │                 ▼     ▼
     │             APPROVED RETURNED
     └─────────────────────────┘
```

When the business asks to insert a Legal Review step next month, or give Finance a different approval threshold, hardcoding those transitions into service methods gets expensive fast.

The problem isn't that your code is messy. The problem is that your application has a **process definition**, and that definition is scattered across your codebase.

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

The moment you want to store workflow definitions in a database, version them, or let an administrator edit them in a UI, JavaScript functions fall apart. You can't serialize a closure to JSON, and you definitely shouldn't `eval()` user-supplied code on your backend.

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

With that in place, the purchase approval workflow becomes a pure, JSON-serializable object—`purchaseApprovalV1` (showing the core manager review transitions below; `submit`, `director-*`, and `resubmit` follow the same shape in the full repo):

```ts
export const purchaseApprovalV1: Omit<WorkflowDefinition, "version"> = {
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
    // ... submit (draft -> manager-review)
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
    // ... director-approve, director-return, resubmit
  ],
};
```

No `eval()`. No arbitrary code execution. Path resolution uses `Object.hasOwn` so prototype properties like `constructor` or `__proto__` can never be traversed. You can store the definition in a JSON column, validate it on publish, diff two versions of it, and evaluate its conditions in ~60 lines of TypeScript.

---

## 4. A workflow engine is more than a state machine

At this point, a reasonable question comes up: *"Why not just use XState, Temporal, or Camunda?"*

Each of those is a great tool, but they solve different problems:

| Tool | What it's built for | What it doesn't give you out of the box |
|---|---|---|
| **XState** | Pure statechart logic (great in-memory foundation) | Row-level visibility, transition forms, audit trails, HTTP action discovery |
| **Temporal** | Durable, distributed, long-running code execution | Human-in-the-loop approval UIs, non-dev config, role-based visibility |
| **Camunda / BPMN** | Enterprise process orchestration | Lightweight integration—heavy operational overhead for a standard CRUD app |
| **Domain Workflow Engine** | Human-driven business records moving through approvals | Not for distributed sagas or high-throughput background jobs |

A state machine handles states and transitions. A business workflow engine has to handle four additional realities:

1. **Authorization:** Not every user can execute every transition. Rules depend on roles, department membership, ownership, and approval limits—and must always be enforced on the backend.
2. **Transition forms:** Rejecting a request requires a `reason`. The form schema belongs on the transition definition itself so the frontend can render it and the backend can validate it before changing state.
3. **Visibility:** Who is even allowed to *see* a request? Reading a record is different from acting on it. A workflow definition can make this explicit with rules like `["requester", "participants", "authorized-actors"]`.
4. **Concurrency & Auditability:** Two managers clicking "Approve" at the same time must not corrupt state, and every transition needs an immutable audit record of who did what, when, and with what form data.

---

## 5. The frontend should not own the workflow

One of the most common bugs in business apps happens when the frontend and backend both implement workflow rules.

The frontend checks `if (status === "manager-review" && user.role === "manager")` to render an Approve button. The backend checks the same rules—plus `amount <= approvalLimit`, which the frontend forgot to update last sprint.

Now the two layers disagree. Users click buttons that fail with 403s, or valid actions never appear in the UI.

Flip the model: **the backend owns the process; the frontend renders what the backend exposes.**

When the frontend fetches a request, the engine returns an `InstanceView` containing the exact transitions available to *that specific actor right now* (instance fields trimmed below for brevity):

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
        "fields": [{ "name": "reason", type: "textarea", required: true }]
      }
    }
  ]
}
```

The UI doesn't need to know that Bob's approval limit is $10,000 or that the request is $15,000. It just renders the buttons the backend handed it—and when Bob clicks one, the backend validates everything again.

---

## 6. Versioning: the problem that appears later

Once workflows are data—and especially once admins can edit them—a harder question shows up:

**What happens when a workflow changes while requests are already in flight?**

Suppose `purchaseApprovalV1` goes `Manager Review → Director Review → Approved`.

An administrator publishes `purchaseApprovalV2`, inserting a mandatory `Legal Review` step before final approval:

```ts
export const purchaseApprovalV2: Omit<WorkflowDefinition, "version"> = {
  ...purchaseApprovalV1,
  states: [
    ...purchaseApprovalV1.states,
    { id: "legal-review", name: "Legal Review", type: "intermediate" },
  ],
  transitions: [
    ...purchaseApprovalV1.transitions.filter((t) => t.id !== "director-approve"),
    {
      id: "director-to-legal",
      from: "director-review",
      to: "legal-review",
      name: "Send to Legal",
      allowedRoles: ["director"],
    },
    {
      id: "legal-approve",
      from: "legal-review",
      to: "approved",
      name: "Legal Approve",
      allowedRoles: ["legal"],
    },
  ],
};
```

What should happen to a request currently sitting in `Director Review`?

The safest default is **immutable versioned definitions**:

- Publishing a change creates a new version (`v2`). `v1` is never mutated.
- Every `WorkflowInstance` pins the `workflowVersion` it was created under.
- New requests automatically start on the latest version (`v2`).
- In-flight requests finish on `v1` unless you explicitly migrate them.

```ts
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
```

Months later, when an auditor asks why a request bypassed Legal Review, the answer is right there in the record: it ran on `v1`.

---

## 7. What we built: a minimal TypeScript workflow engine

To prove this doesn't require a massive framework, I built **`mini-workflow`**—a zero-dependency TypeScript engine in ~340 lines for the engine itself (~520 lines total including types and the declarative condition evaluator).

It exposes four main operations:

- `publishDefinition(def)` — validates states, transitions, and final-state invariants, then publishes an immutable version.
- `startInstance(workflowId, actor, data)` — pins the latest version and starts at the initial state.
- `getInstanceView(instanceId, actor)` — enforces visibility rules and computes `availableTransitions`.
- `executeTransition(instanceId, transitionId, actor, { expectedRevision, formData })` — runs a single, predictable 5-step pipeline:

```ts
// 1. Optimistic concurrency check
if (instance.revision !== options.expectedRevision) {
  throw new WorkflowError("CONCURRENCY_CONFLICT", "...");
}

// 2. Locate valid transition from current state
const transition = definition.transitions.find(
  (t) => t.id === transitionId && t.from === instance.currentState
);
if (!transition) {
  throw new WorkflowError("INVALID_TRANSITION", "...");
}

// 3. Authorize actor + evaluate declarative conditions
if (!this.canExecuteTransition(transition, instance, actor)) {
  throw new WorkflowError("UNAUTHORIZED", "...");
}

// 4. Validate transition form payload if required
if (transition.form) {
  this.validateForm(transition.form, options.formData);
}

// 5. Apply state change + append immutable audit record
instance.currentState = transition.to;
instance.revision += 1;
instance.history.push(auditEntry);
```

Here is the end-to-end scenario in `src/demo.ts` using `purchaseApprovalV1` and `purchaseApprovalV2`:

```ts
type PurchaseData = { title: string; amount: number };

const engine = new WorkflowEngine();

const alice: Actor = { id: "alice", roles: ["requester"], department: "engineering" };
const bob: Actor = { id: "bob", roles: ["manager"], department: "engineering", approvalLimit: 10_000 };
const carol: Actor = { id: "carol", roles: ["manager"], department: "finance", approvalLimit: 10_000 };
const diana: Actor = { id: "diana", roles: ["director"], department: "executive" };

// Publish v1 and start a $15,000 request
engine.publishDefinition(purchaseApprovalV1);

let request = engine.startInstance<PurchaseData>("purchase-approval", alice, {
  title: "GPU Cluster Upgrade",
  amount: 15_000,
});

// Alice submits
({ instance: request } = engine.executeTransition<PurchaseData>(request.id, "submit", alice, {
  expectedRevision: request.revision,
}));

// Backend computes what Bob can do (his limit is $10k, request is $15k)
const bobView = engine.getInstanceView<PurchaseData>(request.id, bob);
// -> ["escalate (form: false)", "manager-reject (form: true)"]
```

Running `npm run demo` ([full code on GitHub](https://github.com/rogeriolaa/mini-workflow)) exercises every piece of the architecture—action discovery, department visibility, form validation, optimistic concurrency, live versioning, and audit logging:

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

Notice what didn't require a single `if (status === ...)` in application code: Bob never even saw the `manager-approve` option because the declarative condition evaluated `15_000 <= 10_000` as `false`. Carol from Finance was blocked from viewing the record. A stale browser tab submitting `revision: 2` was rejected cleanly. And publishing `v2` mid-flight didn't break Diana's approval of Alice's `v1` request.

> **From in-memory to production SQL:** `mini-workflow` stores definitions and instances in `Map`s to keep the example dependency-free, but the exact same contract maps cleanly to Postgres or any relational database. Inside a single transaction, `executeTransition` runs `UPDATE workflow_instances SET current_state = $1, revision = revision + 1 WHERE id = $2 AND revision = $3`—if zero rows are affected, throw `CONCURRENCY_CONFLICT`—followed by an `INSERT INTO workflow_audit_entries`. Definitions live in a `(workflow_id, version, definition_json)` table.

---

## 8. The trade-off: when is this overkill?

If every business application eventually becomes a workflow engine, should every app start with one on day one?

No.

Abstractions have a cost, and a generic engine is the wrong tool for a simple problem. Here is a practical rule of thumb:

- **Keep a `status` field** if you have fewer than 4 states, 1–2 roles, and transitions that rarely change. Hardcoding it is simpler, faster to read, and easier to debug.
- **Extract a workflow engine** when you hit **at least two** of these:
  - Multi-role approvals with conditional routing.
  - Visibility rules that depend on workflow state or department.
  - Mandatory audit trails for compliance or debugging.
  - Business stakeholders asking to tweak approval rules without a code deploy.
  - Multiple modules or apps re-implementing the same approval mechanics.

The goal isn't to build a universal framework up front. It's to recognize the inflection point—after the pain is real, and before the rules are buried under hundreds of conditional branches.

---

## Conclusion: CRUD is the interface. The workflow is the application.

We've spent a lot of time modeling business software around database tables and CRUD endpoints.

The data matters. But in most serious business applications, the real behavior lives in how that data moves through states, who is allowed to move it, what conditions must hold, and what happens next.

When that logic starts leaking across controllers, services, frontend components, and database triggers, stop treating it as incidental application code. Make the workflow a first-class concept.

**We don't build workflow engines. We accidentally grow them inside our business applications.**

Perhaps it's time to build them deliberately.

---

*At what point in your own projects did a simple `status` field turn into an accidental workflow engine? Would you extract a lightweight engine like this, or reach for an off-the-shelf tool?*
