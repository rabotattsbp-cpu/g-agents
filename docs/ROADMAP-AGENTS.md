# G Agents — owner-directed roadmap
2026-12-11. Registry 1.31, blob 9c483ce0b3d90e5d525a36ce9bcdaf2b14dd9b19.
Goal: practical teams of agents with tools, durable workflows, independent verification and local models. Preserve existing memory, knowledge, reasoning and learning engines. External course-inspired ideas are design proposals, not licensed code or verified vendor internals.
## Ordered milestones
1. Learning 2.2.1: stabilize execution; PR #14 candidate 5ea23c01860a54c7c57150d101632dbb40360076. All 10 CI jobs passed, but model gate failed. Three paired passes: Qwen3 15/18 (regression 9/9, fresh 6/9), Qwen2.5 9/18 (regression 3/9, fresh 6/9). Peak 3156 and 1315 MiB respectively. Evidence registry c7608d35453b1b5163ff1f7d2a808d584418d9f5. Runs 48546107859, 48546107867, 48546107858, 48546107836. Original 12 fixed +16 random scenarios =28; erroneous extra pair removed. No model promotion.
2. Learning 2.3: experimental repair of coefficient errors, general decomposition and bounded self-correction. Preserve historical successes, formal proof, independent fresh tasks and existing thresholds; three paired real runs. No task-specific answers or hidden-test leakage.
3. Workflow Engine: durable task DAG, bounded retries, idempotency, recovery, cancellation and parallelism; crash/replay tests.
4. Tool Engine: typed tool contracts, least privilege, approvals, audit, timeouts and untrusted input handling; denial and injection tests.
5. Agent Teams: planner, researcher, developer, analyst and independent reviewer; role separation and bounded delegation; end-to-end task tests.
6. Intelligence Integration: memory, knowledge/RAG, model routing, reasoning and learning with provenance and regression tests.
7. Security: isolation, secrets protection, budgets and adversarial tests from the first stage onward.
8. Inspector: independent verification, evidence and regression monitoring; no self-certification.
9. Control Center: interface contract with separate project, no deployment.
10. Stable 1.0: satisfy docs/RELEASE-GATE.md, critical-risk tests, verified independent ZIP, update checks and explicit owner release approval.
## Research candidates
n8n (workflow patterns), Dify (knowledge and tools), Ollama (local inference), Relevance AI (team patterns). Verify official documentation, licenses, costs and compatibility before adoption. No dependency adoption authorized by this document.
## Constraints
Experimental branches only; no main merge, paid compute, deployment, automatic promotion or publication. Preserve tests. Record actual candidate SHA, evidence, blockers and next action per block. Current next action: experimental Learning 2.3 design to resolve model quality failures, not promotion of 2.2.1.
