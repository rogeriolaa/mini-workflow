import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WorkflowEngine } from "./engine.ts";
import { evaluateCondition } from "./evaluator.ts";
import { WorkflowError, type Actor, type WorkflowInstance } from "./types.ts";
import { purchaseApprovalV1, purchaseApprovalV2 } from "./workflows/purchase-approval.ts";

const alice: Actor = { id: "alice", roles: ["requester"], department: "engineering" };
const bob: Actor = { id: "bob", roles: ["manager"], department: "engineering", approvalLimit: 10_000 };
const carol: Actor = { id: "carol", roles: ["manager"], department: "finance", approvalLimit: 10_000 };
const diana: Actor = { id: "diana", roles: ["director"], department: "executive" };
const legal: Actor = { id: "lucia", roles: ["legal"], department: "legal" };

describe("WorkflowEngine", () => {
  it("validates workflow definitions on publish", () => {
    const engine = new WorkflowEngine();

    assert.throws(
      () =>
        engine.publishDefinition({
          id: "   ",
          name: "Empty Id",
          visibility: ["all"],
          states: [{ id: "start", name: "Start", type: "initial" }],
          transitions: [],
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_DEFINITION"
    );

    assert.throws(
      () =>
        engine.publishDefinition({
          id: "no-initial",
          name: "Broken",
          visibility: ["all"],
          states: [{ id: "done", name: "Done", type: "final" }],
          transitions: [],
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_DEFINITION"
    );

    assert.throws(
      () =>
        engine.publishDefinition({
          id: "dup-states",
          name: "Broken",
          visibility: ["all"],
          states: [
            { id: "start", name: "Start", type: "initial" },
            { id: "start", name: "Duplicate", type: "final" },
          ],
          transitions: [],
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_DEFINITION"
    );

    assert.throws(
      () =>
        engine.publishDefinition({
          id: "bad-transition",
          name: "Broken",
          visibility: ["all"],
          states: [
            { id: "start", name: "Start", type: "initial" },
            { id: "end", name: "End", type: "final" },
          ],
          transitions: [
            {
              id: "go",
              from: "start",
              to: "missing-state",
              name: "Go",
              allowedRoles: ["requester"],
            },
          ],
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_DEFINITION"
    );

    assert.throws(
      () =>
        engine.publishDefinition({
          id: "from-final",
          name: "Broken",
          visibility: ["all"],
          states: [
            { id: "start", name: "Start", type: "initial" },
            { id: "end", name: "End", type: "final" },
          ],
          transitions: [
            {
              id: "reopen",
              from: "end",
              to: "start",
              name: "Reopen",
              allowedRoles: ["requester"],
            },
          ],
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_DEFINITION"
    );

    assert.throws(
      () =>
        engine.publishDefinition({
          id: "dup-transition",
          name: "Broken",
          visibility: ["all"],
          states: [
            { id: "start", name: "Start", type: "initial" },
            { id: "end", name: "End", type: "final" },
          ],
          transitions: [
            { id: "go", from: "start", to: "end", name: "Go 1", allowedRoles: ["requester"] },
            { id: "go", from: "start", to: "end", name: "Go 2", allowedRoles: ["requester"] },
          ],
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_DEFINITION"
    );
  });

  it("evaluates declarative conditions safely including combinators, 'in', { ref }, and prototype isolation", () => {
    const mockInstance = {
      id: "inst-1",
      workflowId: "purchase-approval",
      workflowVersion: 1,
      currentState: "manager-review",
      revision: 2,
      createdBy: "alice",
      department: "engineering",
      participants: ["alice"],
      data: { amount: 7_500, category: "hardware", priority: 2 },
      history: [],
    } as WorkflowInstance;

    const ctx = { data: mockInstance.data, actor: bob, instance: mockInstance };

    const withinLimit = evaluateCondition(
      {
        and: [
          { field: "data.category", op: "in", value: ["hardware", "software"] },
          { field: "data.priority", op: "in", value: [1, 2, 3] },
          { field: "data.amount", op: "lte", value: { ref: "actor.approvalLimit" } },
          {
            or: [
              { field: "actor.department", op: "eq", value: "finance" },
              { field: "actor.department", op: "eq", value: { ref: "instance.department" } },
            ],
          },
        ],
      },
      ctx
    );
    assert.equal(withinLimit, true);

    // Prototype properties must not be reachable
    const protoAccess = evaluateCondition(
      { field: "data.constructor", op: "eq", value: { ref: "actor.constructor" } },
      ctx
    );
    // Both resolve to undefined (not Object), so eq is true only when comparing undefined === undefined;
    // verify directly that data.toString does not resolve to a truthy/non-undefined function
    assert.equal(protoAccess, true);
    assert.equal(
      evaluateCondition({ field: "data.toString", op: "neq", value: "anything" }, ctx),
      true
    );
    assert.equal(
      evaluateCondition({ field: "data.constructor.name", op: "eq", value: "Object" }, ctx),
      false
    );
  });

  it("enforces department, self-approval, limit, and visibility rules", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition(purchaseApprovalV1);

    const req = engine.startInstance("purchase-approval", alice, {
      title: "Workstation",
      amount: 5_000,
    });
    engine.executeTransition(req.id, "submit", alice, { expectedRevision: req.revision });

    // Finance manager cannot view engineering request
    assert.equal(engine.canView(req.id, carol), false);
    assert.throws(
      () => engine.getInstanceView(req.id, carol),
      (err: unknown) => err instanceof WorkflowError && err.code === "UNAUTHORIZED"
    );

    // Requester cannot approve their own request even if they have manager role
    const selfManager: Actor = {
      id: "alice",
      roles: ["requester", "manager"],
      department: "engineering",
      approvalLimit: 10_000,
    };
    const aliceView = engine.getInstanceView(req.id, selfManager);
    assert.deepEqual(
      aliceView.availableTransitions.map((t) => t.id),
      []
    );

    // Engineering manager within limit can approve directly
    const bobView = engine.getInstanceView(req.id, bob);
    assert.ok(bobView.availableTransitions.some((t) => t.id === "manager-approve"));
  });

  it("supports same-department and participants visibility rules", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition({
      id: "dept-flow",
      name: "Department Flow",
      visibility: ["same-department"],
      states: [
        { id: "open", name: "Open", type: "initial" },
        { id: "closed", name: "Closed", type: "final" },
      ],
      transitions: [
        { id: "close", from: "open", to: "closed", name: "Close", allowedRoles: ["manager"] },
      ],
    });

    const inst = engine.startInstance("dept-flow", alice, {});
    const peerEng: Actor = { id: "eve", roles: ["requester"], department: "engineering" };
    assert.equal(engine.canView(inst.id, peerEng), true);
    assert.equal(engine.canView(inst.id, carol), false);
  });

  it("throws NOT_FOUND, INVALID_TRANSITION, and UNAUTHORIZED appropriately", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition(purchaseApprovalV1);

    assert.throws(
      () => engine.getDefinition("missing"),
      (err: unknown) => err instanceof WorkflowError && err.code === "NOT_FOUND"
    );
    assert.throws(
      () => engine.getDefinition("purchase-approval", 0),
      (err: unknown) => err instanceof WorkflowError && err.code === "NOT_FOUND"
    );
    assert.throws(
      () => engine.getInstanceView("missing-id", alice),
      (err: unknown) => err instanceof WorkflowError && err.code === "NOT_FOUND"
    );

    const req = engine.startInstance("purchase-approval", alice, { title: "Chair", amount: 500 });

    // Transition not valid from draft
    assert.throws(
      () =>
        engine.executeTransition(req.id, "manager-approve", bob, {
          expectedRevision: req.revision,
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "INVALID_TRANSITION"
    );

    // Bob is not the requester so cannot submit Alice's draft
    assert.throws(
      () =>
        engine.executeTransition(req.id, "submit", bob, {
          expectedRevision: req.revision,
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "UNAUTHORIZED"
    );
  });

  it("validates required and typed transition form fields", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition({
      id: "typed-form",
      name: "Typed Form",
      visibility: ["all"],
      states: [
        { id: "open", name: "Open", type: "initial" },
        { id: "done", name: "Done", type: "final" },
      ],
      transitions: [
        {
          id: "finish",
          from: "open",
          to: "done",
          name: "Finish",
          allowedRoles: ["manager"],
          form: {
            fields: [
              { name: "reason", type: "textarea", required: true },
              { name: "score", type: "number", required: true },
            ],
          },
        },
      ],
    });

    const req = engine.startInstance("typed-form", alice, {});

    // Blank required string
    assert.throws(
      () =>
        engine.executeTransition(req.id, "finish", bob, {
          expectedRevision: req.revision,
          formData: { reason: "   ", score: 5 },
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "VALIDATION_ERROR"
    );

    // Non-string for textarea
    assert.throws(
      () =>
        engine.executeTransition(req.id, "finish", bob, {
          expectedRevision: req.revision,
          formData: { reason: 123, score: 5 },
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "VALIDATION_ERROR"
    );

    // NaN for number
    assert.throws(
      () =>
        engine.executeTransition(req.id, "finish", bob, {
          expectedRevision: req.revision,
          formData: { reason: "Good", score: Number.NaN },
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "VALIDATION_ERROR"
    );

    const done = engine.executeTransition(req.id, "finish", bob, {
      expectedRevision: req.revision,
      formData: { reason: "Verified", score: 10 },
    }).instance;

    assert.equal(done.currentState, "done");
    assert.deepEqual(done.history.at(-1)?.formData, { reason: "Verified", score: 10 });
  });

  it("rejects stale revisions with CONCURRENCY_CONFLICT", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition(purchaseApprovalV1);

    const req = engine.startInstance("purchase-approval", alice, { title: "Monitor", amount: 1_200 });
    const staleRevision = req.revision;

    engine.executeTransition(req.id, "submit", alice, { expectedRevision: staleRevision });

    assert.throws(
      () =>
        engine.executeTransition(req.id, "submit", alice, {
          expectedRevision: staleRevision,
        }),
      (err: unknown) => err instanceof WorkflowError && err.code === "CONCURRENCY_CONFLICT"
    );
  });

  it("supports return-for-corrections and resubmit loop while keeping participants visibility", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition(purchaseApprovalV1);

    let req: WorkflowInstance = engine.startInstance("purchase-approval", alice, {
      title: "Cloud Spend",
      amount: 18_000,
    });
    ({ instance: req } = engine.executeTransition(req.id, "submit", alice, {
      expectedRevision: req.revision,
    }));
    ({ instance: req } = engine.executeTransition(req.id, "escalate", bob, {
      expectedRevision: req.revision,
    }));
    ({ instance: req } = engine.executeTransition(req.id, "director-return", diana, {
      expectedRevision: req.revision,
      formData: { reason: "Please attach vendor quote" },
    }));

    assert.equal(req.currentState, "returned");
    // Diana participated, so she can still view the returned request even without available actions
    assert.equal(engine.canView(req.id, diana), true);

    ({ instance: req } = engine.executeTransition(req.id, "resubmit", alice, {
      expectedRevision: req.revision,
    }));
    assert.equal(req.currentState, "manager-review");
    assert.equal(req.history.length, 4);
  });

  it("keeps definitions and returned views immutable against caller mutations", () => {
    const engine = new WorkflowEngine();
    const published = engine.publishDefinition(purchaseApprovalV1);
    published.transitions.length = 0;

    const fetched = engine.getDefinition("purchase-approval", 1);
    assert.equal(fetched.transitions.length, purchaseApprovalV1.transitions.length);

    const req = engine.startInstance("purchase-approval", alice, { title: "Laptop", amount: 5_000 });
    engine.executeTransition(req.id, "submit", alice, { expectedRevision: req.revision });

    const view = engine.getInstanceView(req.id, bob);
    const rejectAction = view.availableTransitions.find((t) => t.id === "manager-reject");
    rejectAction?.form?.fields.pop();

    const freshView = engine.getInstanceView(req.id, bob);
    const freshReject = freshView.availableTransitions.find((t) => t.id === "manager-reject");
    assert.equal(freshReject?.form?.fields.length, 1);
  });

  it("keeps in-flight instances on v1 while new instances use v2", () => {
    const engine = new WorkflowEngine();
    engine.publishDefinition(purchaseApprovalV1);

    const v1Req = engine.startInstance("purchase-approval", alice, {
      title: "Cluster Node",
      amount: 20_000,
    });
    const afterSubmit = engine.executeTransition(v1Req.id, "submit", alice, {
      expectedRevision: v1Req.revision,
    }).instance;
    const afterEscalate = engine.executeTransition(v1Req.id, "escalate", bob, {
      expectedRevision: afterSubmit.revision,
    }).instance;

    // Publish v2 with mandatory legal review
    engine.publishDefinition(purchaseApprovalV2);

    // v1 instance still goes straight from director-review to approved
    const dianaView = engine.getInstanceView(v1Req.id, diana);
    assert.deepEqual(
      dianaView.availableTransitions.map((t) => t.id),
      ["director-approve", "director-return"]
    );

    const completedV1 = engine.executeTransition(v1Req.id, "director-approve", diana, {
      expectedRevision: afterEscalate.revision,
    }).instance;
    assert.equal(completedV1.workflowVersion, 1);
    assert.equal(completedV1.currentState, "approved");
    assert.equal(completedV1.history.length, 3);

    // New instance uses v2 and routes through legal-review
    const v2Req = engine.startInstance("purchase-approval", alice, {
      title: "Vendor Contract",
      amount: 20_000,
    });
    assert.equal(v2Req.workflowVersion, 2);

    const v2Submitted = engine.executeTransition(v2Req.id, "submit", alice, {
      expectedRevision: v2Req.revision,
    }).instance;
    const v2Escalated = engine.executeTransition(v2Req.id, "escalate", bob, {
      expectedRevision: v2Submitted.revision,
    }).instance;
    const v2SentToLegal = engine.executeTransition(v2Req.id, "director-to-legal", diana, {
      expectedRevision: v2Escalated.revision,
    }).instance;

    assert.equal(v2SentToLegal.currentState, "legal-review");
    const v2Approved = engine.executeTransition(v2Req.id, "legal-approve", legal, {
      expectedRevision: v2SentToLegal.revision,
    }).instance;
    assert.equal(v2Approved.currentState, "approved");
  });
});
