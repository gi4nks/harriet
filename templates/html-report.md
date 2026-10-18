# Structured analysis → HTML report

When the user asks for a structured analysis (analyze/design with structured
output expected), produce a **tractable HTML report artifact** in `docs/` rather
than a prose-only reply.

The harness decides *when* (this rule). This template decides *how*.

Required structure (keep ≤ 500 chars of JSX-carrying logic; the report itself
may be long):

1. Title + short framing of the decision under analysis.
2. Tradeoffs table: option, pros, cons, recommendation.
3. A decision record: chosen option + reason.
4. Any rate-limit / cost / latency consideration called out explicitly.

File naming: `docs/<topic>-analysis.html`. Link it from the reply so the agent
and user can open it.