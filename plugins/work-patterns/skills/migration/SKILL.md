---
name: migration
description: Change data, a schema, an API, a setting or a dependency in steps that can be undone. Use when old and new versions may run side by side.
---
# Migration

1. First map what reads and writes the thing today, what shape the data has, and how long old and new must work together.
2. Write down the way forward and the way back before changing anything.
3. Keep existing data. Anything that destroys data is its own step and needs its own clear yes from the person.
4. Order the work: add the new, move across, check, and only then remove the old.
5. Make every step safe to run twice, and make a half-finished run easy to see.
6. At each stage, check both the old path and the new path.

Do the stage you were asked for, prove it, and stop. Never do the final removal of the old way on your own.
