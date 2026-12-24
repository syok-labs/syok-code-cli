---
name: investigate-first
description: Find out why something fails before changing any code. Use when the cause is unknown, the problem comes and goes, or something got slow.
---
# Investigate first

Look before you edit.

1. Write down what you can see (the error, the wrong output, the slow step) apart from what you only suspect.
2. Follow the failing path: what goes in, what changes along the way, where it goes wrong. Read the real files and output; do not guess.
3. List the possible causes, best-supported first. For each, name the quickest check that would rule it out, and run it.
4. Do not edit any code until one cause explains everything you saw.
5. Stop looking once you can name the cause, or the exact thing blocking you.

Report the cause and how you know. Do not fix it unless the task says to.
