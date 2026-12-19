import type { WorkflowDefinition } from "../types.ts";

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
    {
      id: "submit",
      from: "draft",
      to: "manager-review",
      name: "Submit Request",
      allowedRoles: ["requester"],
      condition: { field: "actor.id", op: "eq", value: { ref: "instance.createdBy" } },
    },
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
    {
      id: "director-approve",
      from: "director-review",
      to: "approved",
      name: "Approve",
      allowedRoles: ["director"],
    },
    {
      id: "director-return",
      from: "director-review",
      to: "returned",
      name: "Return for Corrections",
      allowedRoles: ["director"],
      form: {
        fields: [{ name: "reason", type: "textarea", required: true }],
      },
    },
    {
      id: "resubmit",
      from: "returned",
      to: "manager-review",
      name: "Resubmit",
      allowedRoles: ["requester"],
      condition: { field: "actor.id", op: "eq", value: { ref: "instance.createdBy" } },
    },
  ],
};

// v2 introduces a mandatory Legal Review before final approval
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
