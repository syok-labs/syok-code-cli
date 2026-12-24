---
name: lean-build
description: Build a new feature with only what was asked. Use for new behaviour, a new screen, or a new connection to another service, where it is easy to build too much.
---
# Lean build

Deliver one complete, small result that fits how the project already works.

1. Write down how the person will know it works, and what is NOT part of the job.
2. Find where the feature starts and which parts of the code own the rules it touches. Reuse what is already there.
3. Build the whole path from start to finish, through every part that must change. Do not squeeze it into one file just to be small.
4. Leave out extra modes, settings, providers and polish unless the task needs them. Add a new dependency, service or setting only when the feature cannot work without it, and say why.
5. Keep the project building and running at every step.

Run it once end to end and run the one test that proves it. Stop when that passes. Mention only what you left out on purpose and when it would become needed.
