---
name: safe-refactor
description: Restructure code so it behaves exactly the same. Use for moving, splitting, merging or cleaning up code, where tests must wrap every change.
---
# Safe refactor

1. Decide what must stay the same (results, errors, order, public names). Run the tests now, so you know what passes before you start.
2. Do no feature work in this job. If you find a bug, note it and carry on.
3. Move one piece of ownership at a time, and keep the project building and passing after each step.
4. Keep public names and shapes as they are unless the task says to change them.
5. Add no new dependency or setting unless the structure cannot work without it.

Run the same tests again afterwards. Stop when behaviour matches and the structure asked for is in place.
