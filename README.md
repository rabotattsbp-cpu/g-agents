# G Agents 0.1
Deterministic orchestration foundation for G Director, G Developer and G Inspector.
Canonical policy: [G Registry](https://github.com/rabotattsbp-cpu/g-core/blob/main/G_REGISTRY.md). Proposed role specification is G Core PR #1; it is not yet merged.
This package contains a state machine, role adapters, local persistent journal, explicit proposal executor and tests, not autonomous LLM agents. No API credentials, model calls, paid services, repository writes, merges or deployments. Evidence supplied to the state machine is not authenticated by it. Production integration must verify identities, repository state and CI directly using a trusted backend; keep task data outside public Git.
Run `npm test` (Node 22+, no dependencies). CI runs on standard Ubuntu 24.04 three times.
Local prototypes: [journal](docs/JOURNAL.md) and [executor](docs/EXECUTOR.md). Next: authenticated adapters, independent evidence retrieval, process isolation and model execution with explicit cost limits, then connect the Control Center. No release without actual applicable tests and explicit authorization.

Experimental freeze: see [stable 1.0 release gate](docs/RELEASE-GATE.md). New read-only candidate evidence collector and local execution budget: [limitations and integration](docs/EVIDENCE.md). No runtime release or merge to main.
