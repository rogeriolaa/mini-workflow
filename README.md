# `mini-workflow`

A minimal, zero-dependency TypeScript workflow engine demonstrating declarative transition rules, immutable definition versioning, row-level visibility, action discovery (`InstanceView`), transition form validation, optimistic concurrency control, and immutable audit logs.

## Directory Structure

```text
mini-workflow/
├── package.json
├── tsconfig.json
├── ARTICLE.md                          # Companion Medium article draft
└── src/
    ├── types.ts                        # Core domain types & typed errors
    ├── evaluator.ts                    # Safe declarative condition engine (no eval, prototype-isolated)
    ├── engine.ts                       # WorkflowEngine (versioning, auth, forms, audit, concurrency)
    ├── workflows/
    │   └── purchase-approval.ts        # Purchase Approval v1 & v2 definitions
    ├── demo.ts                         # End-to-end runnable scenario
    └── engine.test.ts                  # Comprehensive node:test unit suite
```

## Requirements

- Node.js `>= 22.6.0` (uses native TypeScript type stripping via `--experimental-strip-types` and `node:test`)

## Quick Start

```bash
npm install
npm run typecheck
npm test
npm run demo
```
