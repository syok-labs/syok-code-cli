---
description: Pick the right working habit for a task (look first, build lean, patch, refactor, migrate, verify) and follow it
---
Do this task with the working habit that fits it best. The task: $ARGUMENTS

If no task was given, ask for it.

Choose ONE of these six skills, by what the task is, and open it with the skill tool before you start:
- investigate-first: something fails or is slow and the cause is not known yet.
- surgical-patch: a known bug or a small behaviour change.
- lean-build: a new feature or a new connection to another service.
- safe-refactor: restructure code without changing what it does.
- migration: change data, a schema, an API, a setting or a dependency, with a way back.
- verify-and-stop: the work is finished and only needs proof.

Say in one line which one you chose and why. If two fit, do them in the order that makes sense (usually investigate-first, then surgical-patch, then verify-and-stop). Then follow the skill's steps exactly: read the real files, run the real tests, and do not edit anything the skill says to leave alone.

When you finish, report what you changed, which checks you ran and what each one showed. Say plainly if a check could not run.
