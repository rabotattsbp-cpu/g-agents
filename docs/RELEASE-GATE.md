# G Agents stable 1.0 release gate

Owner decision: 2026-12-09. Runtime main is frozen at the initial commit; experimental PR #1 stays draft. No merge, automatic merge, tag/release, production deployment or activation of paid services until owner explicitly approves the exact tested candidate. CI success alone never lifts this rule. This document and draft state do not constitute administrator branch protection.

Required evidence on the same candidate and base SHA:
- Director: real model planning on approved tasks, scope and risk enforcement, rejection of malicious instructions.
- Developer: real implementation in isolated disposable workspaces, restricted tools and verified changed paths; no writes to main.
- Inspector: separate execution context and credentials, independent review and direct CI evidence; reject forged or stale evidence.
- Orchestrator/Executor: durable task identity, bounded execution, cancellation, recovery, idempotency, and concurrent operation tests.
- Journal: confidential durable storage, integrity, backups and restoration; failure and concurrent-writer tests.
- End to end: actual tasks in a disposable repository with separate roles, interruption/restart, adverse inputs, no unauthorized writes, resource/cost caps, no data leakage.
- At least three full critical-risk test passes and additional stress tests according to current G Registry, independent regression and applicable integration/auto-update checks. Record actual artifacts and limitations; no synthetic fixtures as proof of live AI.
- Control Center must distinguish real agent activity from CI and historical data. Confirm deployment and device behavior separately.
- All material defects resolved, owner reviews final SHA and explicitly authorizes first 1.0 release. New changes invalidate affected evidence.

Do not represent this checklist as already satisfied. The public Git repository contains only code and synthetic fixtures, no real task records, secrets or private evidence.
