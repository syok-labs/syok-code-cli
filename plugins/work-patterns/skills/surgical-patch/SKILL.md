---
name: surgical-patch
description: Fix a bug or make a small behaviour change at the narrowest place that owns it. Use when you must not break the code around it.
---
# Surgical patch

1. Make the failure happen first, if that is quick. If it is not, collect the best evidence you can instead.
2. Follow it back to the part of the code that is really wrong.
3. Change the smallest layer that owns the wrong behaviour. Do not patch over it somewhere else.
4. Leave everything else alone: no renaming, no tidying, no new abstractions, and do not undo the person's own changes.
5. Add only the test that would have caught this bug.

Run that test and the nearest tests that could be affected. Stop when the failure is gone and the new test passes.
