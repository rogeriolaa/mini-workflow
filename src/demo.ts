import { WorkflowEngine } from "./engine.ts";
import { WorkflowError, type Actor } from "./types.ts";
import { purchaseApprovalV1, purchaseApprovalV2 } from "./workflows/purchase-approval.ts";

type PurchaseData = {
  title: string;
  amount: number;
};

const engine = new WorkflowEngine();

// Actors
const alice: Actor = { id: "alice", roles: ["requester"], department: "engineering" };
const bob: Actor = { id: "bob", roles: ["manager"], department: "engineering", approvalLimit: 10_000 };
const carol: Actor = { id: "carol", roles: ["manager"], department: "finance", approvalLimit: 10_000 };
const diana: Actor = { id: "diana", roles: ["director"], department: "executive" };

// 1. Publish v1 and start a $15,000 purchase request
const v1 = engine.publishDefinition(purchaseApprovalV1);
console.log(`Published ${v1.id} v${v1.version}`);

let request = engine.startInstance<PurchaseData>("purchase-approval", alice, {
  title: "GPU Cluster Upgrade",
  amount: 15_000,
});

// 2. Alice submits the request
({ instance: request } = engine.executeTransition<PurchaseData>(request.id, "submit", alice, {
  expectedRevision: request.revision,
}));

// 3. Backend tells the frontend what Bob (engineering manager) can do
const bobView = engine.getInstanceView<PurchaseData>(request.id, bob);
console.log("\nAvailable transitions for Bob ($15k request, $10k limit):");
console.log(bobView.availableTransitions.map((t) => `${t.id} (form: ${t.requiresForm})`));

// 4. Visibility check: Carol (finance manager) cannot even view Engineering's request
console.log("\nCan Carol (Finance) view Alice's request?", engine.canView(request.id, carol));

// 5. Form validation: rejecting without a reason fails
try {
  engine.executeTransition<PurchaseData>(request.id, "manager-reject", bob, {
    expectedRevision: request.revision,
    formData: {},
  });
} catch (err) {
  if (err instanceof WorkflowError) {
    console.log(`\nForm validation caught [${err.code}]: ${err.message}`);
  }
}

// 6. Bob escalates to Director
const staleRevision = request.revision;
({ instance: request } = engine.executeTransition<PurchaseData>(request.id, "escalate", bob, {
  expectedRevision: request.revision,
}));

// 7. Optimistic concurrency check: a stale tab trying to act on the old revision fails
try {
  engine.executeTransition<PurchaseData>(request.id, "escalate", bob, {
    expectedRevision: staleRevision,
  });
} catch (err) {
  if (err instanceof WorkflowError) {
    console.log(`\nConcurrency guard caught [${err.code}]: ${err.message}`);
  }
}

// 8. Admin publishes v2 (adds Legal Review) while Alice's v1 request is still in flight
const v2 = engine.publishDefinition(purchaseApprovalV2);
console.log(`\nPublished ${v2.id} v${v2.version}`);

// Diana's view of Alice's in-flight v1 request still uses v1 (direct approval)
const dianaV1View = engine.getInstanceView<PurchaseData>(request.id, diana);
console.log(
  `Diana's actions on v${request.workflowVersion} request:`,
  dianaV1View.availableTransitions.map((t) => t.id)
);

({ instance: request } = engine.executeTransition<PurchaseData>(request.id, "director-approve", diana, {
  expectedRevision: request.revision,
}));

// Meanwhile, a brand-new request automatically uses v2
const newRequest = engine.startInstance<PurchaseData>("purchase-approval", alice, {
  title: "Enterprise License",
  amount: 25_000,
});
console.log(`New request pinned to version: v${newRequest.workflowVersion}`);

// 9. Print immutable audit log
console.log("\nAudit History for Alice's Request:");
for (const entry of request.history) {
  console.log(
    `  [${entry.timestamp}] ${entry.actorId}: ${entry.fromState} --(${entry.transitionId})--> ${entry.toState}`
  );
}
