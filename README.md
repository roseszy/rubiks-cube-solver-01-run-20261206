# Rubik's Cube Solver — two-phase, geometry-derived tables

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/roseszy/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/roseszy/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

An entry for make.fun's [rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
bounty: solve ten scrambled 3x3x3 cubes as short as possible in the half-turn metric.

`main.ts` (Node 22, standard library only, no network) implements Kociemba's
two-phase algorithm from scratch. Every move and pruning table is derived at
startup from cube geometry — cubie coordinates and sticker normals — so the
repository ships no lookup tables. Phase 1 drives twist/flip/slice coordinates
into the subgroup G1 = <U, D, R2, L2, F2, B2> (pruned by twist×slice,
flip×slice and twist×flip tables); phase 2 solves inside G1 (pruned by
corner×slice-perm and edge×slice-perm tables). For short solutions the search
enumerates phase-1 solutions of increasing length with heuristic move
ordering, solves phase 2 for each under a tightening bound, and repeats on
the inverse cube and the two other subgroup axes (whole-cube rotations),
keeping the best total. Work is budgeted by search nodes, never by the clock,
so two runs on the same set are byte-identical.

On the kit's practice set it averages 19.1 moves per cube (score 702,992) in
about 19 s for all ten cubes including table generation.

Run it locally:

    mkdir -p out && MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
