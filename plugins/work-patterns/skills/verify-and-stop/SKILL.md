---
name: verify-and-stop
description: Prove that finished work meets its conditions, and do nothing more. Use for checks, last-mile proof and running the agreed tests.
---
# Verify and stop

1. Turn each condition for "done" into the smallest check that proves it.
2. Reuse a result that is still true for the current files; do not rerun what has not changed.
3. Run the narrow checks first, then the wider ones.
4. Report each check as exactly one of: passed, failed, could not run, or blocked.
5. Do not change product code unless the request includes fixing. Do not add polish, cleanup or extra tests after everything passes.

When the proof is complete, stop. Report the commands, their results, and any risk that is still open. Nothing else.
