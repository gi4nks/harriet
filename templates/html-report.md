# Structured analysis -> HTML report

When the user asks for a structured analysis (analyze/design with structured
output expected), produce a **self-contained HTML report artifact** in `docs/`
rather than a prose-only reply.

Harriet decides *when* via policy rules. This template defines *how*.

Required structure:

1. Title and short framing of the decision under analysis.
2. Tradeoffs table: option, pros, cons, recommendation.
3. A decision record: chosen option and reason.
4. Any rate-limit, cost, or latency considerations called out explicitly.

File naming: `docs/<topic>-analysis.html`. Link it from the reply so the agent
and user can open it.
