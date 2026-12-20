# Benchmarks

How keyfold compares with its alternatives and with its own earlier builds,
how that is measured, and how to reproduce it. The suite lives in `bench/`, a
private workspace package that is not published to npm.

Read ratios between rows, not absolute numbers: they move with the machine,
the load and the Node version. Every table below is labelled with the commit,
Node version, `NODE_ENV`, machine and date it was measured on, and every timed
table also with the load average, so a later change leaves it dated rather
than wrong.

## Method

- **Clock.** Timing uses main-thread CPU time (`process.threadCpuUsage`), not
  wall time. On a loaded host wall time mostly measures scheduling; CPU time
  measures the work and excludes parallel GC helper threads. This needs Node
  22.19 or newer; the tables were measured on Node 24.24.0, which runs the
  TypeScript sources directly.
- **Production builds.** The bench sets `NODE_ENV=production` before any
  contender loads, so Mutative loads its production build and Immer skips its
  development checks. `size.ts` bundles with the same setting.
- **Batching.** A timed call runs a workload's batch of independent passes
  from the same base. One W3 pass takes a few microseconds against a clock read
  of under a microsecond, so W3 batches 64 passes per call; the other workloads
  batch one. Throughput is passes per CPU second.
- **Verification.** Before timing, every contender runs every step outside
  the timed region. Each result must deep-equal the reference trajectory, and
  each step's input must still deep-equal its expected value; the first
  mismatch throws with the contender, workload and frame number.
- **Fresh state.** Deltas are deep-frozen, and each contender gets its own
  freshly built base, so one contender cannot change what the next one sees.
- **Steady state.** Every timed call reuses the contender's base, after one
  untimed pass. Immer freezes the base it was given on its first pass, so that
  pass settles it and every sample sees the same input, as it does in an app
  whose state Immer produced.

### Contenders

Each contender gets the same change in its own wire format, derived outside
the timed region.

| contender            | what is timed                                                                                                                     | wire format                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| keyfold              | `merge(state, delta)`                                                                                                             | keyfold delta                                              |
| spread reducer       | a hand-written recursive spread with filter/map/append by id (`bench/reducer.ts`); no equality checks                             | keyfold delta                                              |
| Immer / Mutative     | `produce` / `create` with a generic mutable recipe: index the draft list by id, `Object.assign`, `splice`, `push`; default config | keyfold delta                                              |
| Immer `applyPatches` | apply a minimal index-addressed patch                                                                                             | JSON Patch; the producer must know the client's list order |
| `replaceEqualDeep`   | diff the previous state against the full next snapshot                                                                            | full snapshot, already parsed                              |
| lodash.merge         | `merge(structuredClone(state), sparse index-addressed delta)`                                                                     | cannot express inserts or removals by identity (n/a)       |
| json-merge-patch     | `apply(structuredClone(state), patch)` (it mutates its target)                                                                    | RFC 7396; a keyed list travels whole                       |
| fast-json-patch      | `applyPatch(state, ops, false, false)` (it deep-clones internally)                                                                | JSON Patch as above                                        |

### Workloads

- **W1** a 10,000-item keyed list (four containers per item); update one
  field of one item.
- **W2** the same list: 50 updates, 10 removals and 10 inserts in one delta.
- **W3** a config tree with 6-way fan-out over 4 levels (1,296 leaf records);
  change 3 leaves.
- **W4** a delta that restates current values on the 10,000-item list.
- **W5** 1,000 frames into a dashboard of 200 widgets and about 30 alerts: 60%
  widget updates (a third of them replace a 20-point series), 20% heartbeats
  that change nothing, 10% alert inserts and 10% alert removals. One op is the
  whole stream.
- **W6** the W1 list declared whole by one `{ $all }`: 10 inserts and the last
  10 items move to the front, 50 entries patch one field, 10 items are omitted,
  and every other entry is a bare identity. The hand-written reducer cannot
  run a complete list, so W6 verifies against an explicit expected state and
  only `compare.ts` times it. It is skipped, with a note under the table, when
  the baseline cannot fold `{ $all }`, as every release before it cannot.

### What the checks mean

- **Matched the reference at every step**: each result deep-equals what the
  hand-written reducer produces for the same steps.
- **Input values unchanged**: each step's input still deep-equals its expected
  value afterwards. This is a value check, not a claim that nothing was
  mutated: Immer freezes the trees it returns, including subtrees shared with
  the base it was given.
- **Untouched containers that kept their reference**: a container is
  untouched when it deep-equals its counterpart in the previous state,
  matching keyed items by identity and everything else by property name. The
  cell is the share of untouched containers that kept their reference, summed
  over all frames, which is what lets `React.memo`, selectors and
  `useSyncExternalStore` skip work. Any loss also shows its counts, since
  rounding can hide one. `root r/n` counts how many of the n frames whose
  value did not change returned the previous state itself.

## Reproduce

Run from the repository root. Each script builds keyfold first, and the bench
imports the built `dist`, which is what users get.

```sh
vp install
vp run @b2m9/keyfold-bench#bench                # contender tables
vp run @b2m9/keyfold-bench#bench keyfold immer  # only contenders with these name prefixes
vp run @b2m9/keyfold-bench#size                 # bundle sizes
```

`--time <ms>` sets the CPU time per task (default 500). Pass arguments after
the task name without a `--` separator.

### Comparing two keyfold builds

`compare.ts` times this checkout's build against another built keyfold entry.
tinybench times tasks one after another, so each round times only the pair, in
a fresh Bench, alternating which goes first. It reports the median
candidate/baseline CPU time per op over the rounds (default 6) with the range.
**A workload regresses when its median ratio is above 1.10.** When the range
straddles 1.10, rerun with a longer `--time`, and report noise that does not
resolve.

Build the baseline in its own worktree so the current checkout does not move:

```sh
DIR=$(mktemp -d)/keyfold-base
(git worktree add --detach "$DIR" origin/main && cd "$DIR" && vp install --frozen-lockfile && vp run build)
vp run @b2m9/keyfold-bench#compare --baseline "$DIR/dist/index.mjs"
git worktree remove --force "$DIR"
```

Use an absolute path for `--baseline`, since the script runs in `bench/`.

## Results

### Throughput

_165d7cd, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.7, 2026-12-19_

Ops per CPU second, higher is better; a W5 op is all 1,000 frames. `±` is the
relative margin of error of the mean.

| contender                          | W1 update 1 of 10k | W2 +10 −10 ~50 of 10k | W3 deep config, 3 leaves | W4 no-op (restated values) | W5 1000-frame stream |
| ---------------------------------- | -----------------: | --------------------: | -----------------------: | -------------------------: | -------------------: |
| keyfold                            |        1,603 ±1.5% |           1,378 ±1.2% |            401,221 ±0.3% |                1,586 ±1.4% |            137 ±0.4% |
| spread reducer (hand-written)      |        2,018 ±1.4% |           1,593 ±1.3% |            518,942 ±0.3% |                2,042 ±1.2% |            224 ±0.4% |
| immer produce (recipe)             |          518 ±1.1% |            48.0 ±1.4% |            151,683 ±0.3% |                  571 ±1.0% |           42.0 ±0.4% |
| immer applyPatches                 |        7,852 ±0.2% |            51.8 ±1.3% |            201,580 ±0.4% |              349,519 ±0.3% |            342 ±0.4% |
| mutative create (recipe)           |          610 ±1.0% |             155 ±6.0% |            256,117 ±0.4% |                  631 ±0.9% |           48.2 ±0.2% |
| replaceEqualDeep (snapshot)        |          232 ±0.3% |             226 ±1.4% |              3,136 ±1.1% |                  228 ±0.4% |           7.14 ±0.7% |
| lodash.merge + structuredClone     |          124 ±1.2% |                   n/a |              2,049 ±0.3% |                  121 ±1.3% |                  n/a |
| json-merge-patch + structuredClone |          126 ±1.0% |             124 ±1.4% |              2,055 ±0.5% |                  123 ±1.2% |           3.37 ±0.1% |
| fast-json-patch applyPatch         |          164 ±0.7% |             164 ±0.9% |              2,709 ±0.7% |                  164 ±0.8% |           8.60 ±0.2% |

### Structural sharing

_165d7cd, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.7, 2026-12-19_

| contender                          | W1 update 1 of 10k | W2 +10 −10 ~50 of 10k | W3 deep config, 3 leaves |       W4 no-op (restated values) |                  W5 1000-frame stream |
| ---------------------------------- | -----------------: | --------------------: | -----------------------: | -------------------------------: | ------------------------------------: |
| keyfold                            |             100.0% |                100.0% |                   100.0% |                 100.0%, root 1/1 |                  100.0%, root 226/226 |
| spread reducer (hand-written)      |             100.0% |                100.0% |                   100.0% | 100.0% (40,003/40,007), root 0/1 |   99.9% (637,280/637,734), root 0/226 |
| immer produce (recipe)             |             100.0% |                100.0% |                   100.0% |                 100.0%, root 1/1 |                  100.0%, root 226/226 |
| immer applyPatches                 |             100.0% |                100.0% |                   100.0% |                 100.0%, root 1/1 |                  100.0%, root 226/226 |
| mutative create (recipe)           |             100.0% |                100.0% |                   100.0% |                 100.0%, root 1/1 |                  100.0%, root 226/226 |
| replaceEqualDeep (snapshot)        |             100.0% |      0.1% (32/39,915) |                   100.0% |                 100.0%, root 1/1 | 99.8% (636,340/637,734), root 226/226 |
| lodash.merge + structuredClone     |    0.0% (0/40,004) |        cannot express |           0.0% (0/2,838) |        0.0% (0/40,007), root 0/1 |                        cannot express |
| json-merge-patch + structuredClone |    0.0% (0/40,004) |       0.0% (0/39,915) |           0.0% (0/2,838) |        0.0% (0/40,007), root 0/1 |          0.0% (0/637,734), root 0/226 |
| fast-json-patch applyPatch         |    0.0% (0/40,004) |       0.0% (0/39,915) |           0.0% (0/2,838) |        0.0% (0/40,007), root 0/1 |          0.0% (0/637,734), root 0/226 |

Every contender that can express a workload matched the reference at every
step and left its input values unchanged.

### Bundle size

_a8deae4, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, 2026-12-20_

Minified, and minified plus gzip level 9, of each contender's tree-shaken
entry point, bundled for the browser by Rolldown (`size.ts`). keyfold is
bundled from its shipped `dist`. On `origin/main` (`0ac4fad`), measured the same
way, `createMerger` is 7.08 KiB and 2.63 KiB; the extracted `indexList` and
`fieldPath` account for the difference.

| entry point                             |       min |   min+gz |
| --------------------------------------- | --------: | -------: |
| keyfold createMerger                    |  7.19 KiB | 2.67 KiB |
| keyfold createDiffer                    |  6.23 KiB | 2.38 KiB |
| spread reducer (hand-written)           |  0.45 KiB | 0.29 KiB |
| immer produce                           | 10.50 KiB | 4.12 KiB |
| immer applyPatches + enablePatches      | 13.83 KiB | 5.23 KiB |
| mutative create                         | 24.14 KiB | 8.33 KiB |
| replaceEqualDeep (@tanstack/query-core) |  0.89 KiB | 0.49 KiB |
| lodash.merge                            | 10.15 KiB | 3.87 KiB |
| json-merge-patch apply                  |  1.10 KiB | 0.58 KiB |
| fast-json-patch applyPatch              | 10.93 KiB | 3.86 KiB |

### Revisions

The copy fast path in `copyPlainObject` against v0.2.0, the release it must
beat by at least 3× on W3, and against `origin/main` before it, which isolates
the change itself: v0.2.0 also differs by later reconcile fixes. The control
compares a build with a copy of itself, which bounds method noise.

Against v0.2.0:

_165d7cd, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.7, 2026-12-19; baseline v0.2.0 (`3eb6a6f`); 6 rounds of 500 ms_

| workload                   | median ratio |       range | speed-up | verdict |
| -------------------------- | -----------: | ----------: | -------: | ------- |
| W1 update 1 of 10k         |        1.075 | 1.073–1.079 |    0.93× | ok      |
| W2 +10 −10 ~50 of 10k      |        1.026 | 1.005–1.046 |    0.97× | ok      |
| W3 deep config, 3 leaves   |        0.252 | 0.250–0.254 |    3.97× | ok      |
| W4 no-op (restated values) |        1.088 | 1.082–1.094 |    0.92× | ok      |
| W5 1000-frame stream       |        0.918 | 0.901–0.920 |    1.09× | ok      |

Against `origin/main` (`b912fa2`):

_165d7cd, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.4, 2026-12-19; baseline `origin/main` (`b912fa2`); 6 rounds of 500 ms_

| workload                   | median ratio |       range | speed-up | verdict |
| -------------------------- | -----------: | ----------: | -------: | ------- |
| W1 update 1 of 10k         |        1.001 | 0.997–1.002 |    1.00× | ok      |
| W2 +10 −10 ~50 of 10k      |        0.950 | 0.945–0.954 |    1.05× | ok      |
| W3 deep config, 3 leaves   |        0.255 | 0.253–0.256 |    3.91× | ok      |
| W4 no-op (restated values) |        1.003 | 0.992–1.005 |    1.00× | ok      |
| W5 1000-frame stream       |        0.859 | 0.848–0.866 |    1.16× | ok      |

Control, the same build against a copy of itself:

_165d7cd, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.3, 2026-12-19; baseline a copy of the same build; 6 rounds of 500 ms_

| workload                   | median ratio |       range | speed-up | verdict |
| -------------------------- | -----------: | ----------: | -------: | ------- |
| W1 update 1 of 10k         |        0.993 | 0.983–0.995 |    1.01× | ok      |
| W2 +10 −10 ~50 of 10k      |        1.003 | 0.985–1.017 |    1.00× | ok      |
| W3 deep config, 3 leaves   |        0.996 | 0.978–1.014 |    1.00× | ok      |
| W4 no-op (restated values) |        1.002 | 0.997–1.006 |    1.00× | ok      |
| W5 1000-frame stream       |        1.000 | 0.995–1.012 |    1.00× | ok      |

The W1 and W4 cost against v0.2.0 does not come from the copy: against
`origin/main` they are at 1.001 and 1.003. It predates this change.

The `indexList` extraction that `createDiffer` shares with `reconcileAll`, and
the `fieldPath` helper `foldObject` now calls, against `origin/main` before
them, with the compare-only W6 exercising `reconcileAll` directly:

_a8deae4, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.8, 2026-12-20; baseline `origin/main` (`0ac4fad`); 6 rounds of 500 ms_

| workload                   | median ratio |       range | speed-up | verdict |
| -------------------------- | -----------: | ----------: | -------: | ------- |
| W1 update 1 of 10k         |        0.994 | 0.989–0.999 |    1.01× | ok      |
| W2 +10 −10 ~50 of 10k      |        1.003 | 0.980–1.017 |    1.00× | ok      |
| W3 deep config, 3 leaves   |        1.001 | 0.998–1.006 |    1.00× | ok      |
| W4 no-op (restated values) |        1.006 | 1.002–1.042 |    0.99× | ok      |
| W5 1000-frame stream       |        1.006 | 1.001–1.013 |    0.99× | ok      |
| W6 complete list over 10k  |        0.991 | 0.978–1.013 |    1.01× | ok      |

Control, the same build against a copy of itself:

_8be1285, Node v24.24.0, NODE_ENV=production, Apple M5 Pro, load 1.7, 2026-12-20; baseline a copy of the same build; 6 rounds of 500 ms_

| workload                   | median ratio |       range | speed-up | verdict |
| -------------------------- | -----------: | ----------: | -------: | ------- |
| W1 update 1 of 10k         |        0.985 | 0.966–0.989 |    1.02× | ok      |
| W2 +10 −10 ~50 of 10k      |        1.006 | 0.987–1.021 |    0.99× | ok      |
| W3 deep config, 3 leaves   |        0.990 | 0.983–1.013 |    1.01× | ok      |
| W4 no-op (restated values) |        1.002 | 0.999–1.025 |    1.00× | ok      |
| W5 1000-frame stream       |        1.002 | 0.994–1.007 |    1.00× | ok      |
| W6 complete list over 10k  |        0.990 | 0.975–1.010 |    1.01× | ok      |

The largest median against `origin/main` is 1.006 (W4 and W5), well under
1.10, so no workload regresses.

## Wins

- **Keyed lists against the draft libraries.** On the 10,000-item list
  keyfold is 3.1× Immer and 2.6× Mutative for one update (W1), and 29× Immer
  and 8.9× Mutative for the churn delta (W2). An idiomatic recipe drafts
  every element it indexes, and `splice` on a draft is expensive.
- **Deep objects against the other sharing appliers.** On W3 keyfold is 2.6×
  Immer, 1.6× Mutative and 2.0× Immer `applyPatches`.
- **Sharing.** keyfold, Immer and Mutative keep every untouched reference and
  return the previous state on all 226 frames of W5 that change nothing. The
  hand-written reducer keeps 99.9% of untouched containers but misses every
  root bailout: it returns a new root on all 226 heartbeats and on W4, so
  whatever compares the root sees a change. `replaceEqualDeep` matches by
  index, so ten removals shift the list and cost 99.9% of the item references
  in W2.
- **Expressiveness.** lodash cannot insert or remove by identity at all,
  merge patch has to ship the whole 10,000-item list, and JSON Patch needs the
  producer to know the client's indices.
- **Size.** About two thirds of Immer and a third of Mutative.

## Losses

- **The hand-written reducer is faster on every workload.** It is 1.29×
  keyfold on deep config (W3), 1.6× on the stream (W5) and 1.2–1.3× on the
  list workloads. It checks nothing and never returns the previous state on
  a no-op, but it is the speed to beat.
- **The stream trails index-addressed patches.** Immer `applyPatches` is 2.5×
  keyfold on W5. On each of the 774 frames that name a keyed list,
  reconciliation scans and validates every base item of that list, even when
  the frame touches one widget.
- **A no-op still costs O(list).** W4 returns `base`, but only after
  validating all 10,000 base items: 1,586 ops/s against 349,519 for
  `applyPatches` with a patch that restates the same values. A no-op must not
  hide corrupt identities, and this is the price of identity addressing over
  index addressing.
- **Index-addressed patches win single updates.** `applyPatches` is 4.9×
  keyfold on W1 when the producer knows the client's order, and loses 27× on
  W2's removals.
- **keyfold is not the smallest.** The hand-written reducer (0.29 KiB),
  `replaceEqualDeep` (0.49 KiB) and json-merge-patch (0.58 KiB) are a fraction
  of keyfold's 2.67 KiB.
