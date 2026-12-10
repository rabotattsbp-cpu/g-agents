# G free hybrid architecture — owner direction 2026-12-10
Owner (iPhone) -> G / GPT in ChatGPT (manual interactive supervisor) -> Director, Developer, Inspector -> Orchestrator -> disposable GitHub Actions CI and Sandbox. Journal and Experience supply bounded historical data. No OpenAI API keys, paid API, paid compute, always-on GitHub hosting, or unattended access to ChatGPT. Existing subscription is not an API entitlement. Human/GPT chat actions are distinct from actual local model activity. GitHub CI runs only bounded development tests.
## Plan
1. Establish manual handoff protocol: exact project/branch/base/candidate/registry SHA, scope, critical checks and bounded resources; return blocked/failed results to the chat.
2. Strengthen reasoning using small free models and measured alternatives; test larger compatible free models only under verified resource/license limits.
3. Improve Memory, Experience, Learning and Knowledge as modules; validate on held-out tasks rather than training on answers.
4. Implement limited real repository work in disposable environments, with independent inspector and verified evidence.
5. Improve recovery, queue, permissions, emergency stop, confidentiality, cost and resource limits.
6. Connect truthful Control Center status and test on iPhone.
7. Meet all existing RELEASE-GATE.md requirements before owner approves exact 1.0 SHA. Main frozen.
## First block
chat-supervisor.mjs is a pure host-side handoff/return schema, not a live GPT adapter. It validates task scope with existing Orchestrator, fixes the experimental branch and critical minimum checks, represents zero paid calls, two attempts, six requests, no write/merge/release permissions. These are declared protocol limits, actual runner enforcement is separate. Return summary marks PASS as needing independent review, failure/blocked as needing chat analysis. It does not authenticate result provenance, read GitHub or invoke agents; caller must verify SHA and actual evidence externally. No production service or automatic escalation to ChatGPT. No private task records in public Git.
Latest observed prior repair benchmark 48466753012: counts only 0/12 complete corrections, counterexample 0/12; held-out matches 16/144 vs 28/144. Do not retry endlessly or treat partial matches as success. This motivates manual escalation. No existing mandatory tests weakened.