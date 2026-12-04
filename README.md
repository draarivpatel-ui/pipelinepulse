# PipelinePulse

PipelinePulse is a static CI pipeline health and cost studio built by Aariv Patel. It runs entirely in the browser with vanilla HTML, CSS and JavaScript. There is no build step, no package dependency and no server-side component.

**Live demo:** [https://aariv.xyz/pipelinepulse/](https://aariv.xyz/pipelinepulse/)

**Video demo:** [Watch the local demo video](video/demo.mp4)

**AI assistance disclosure:** AI coding assistance was used during project refinement and documentation, including preparation of submission copy. The maintainer reviewed, edited and tested the final work.

The studio can load either of two synthetic fixture workflows or a pasted GitHub Actions style workflow. It then maps the job graph, computes duration and queue behavior, prices runner usage, clusters failure patterns, compares optimization presets and exports a tamper-evident telemetry brief.

## What it does

- **Workflow input.** A handwritten YAML subset parser reads jobs, needs, runner labels, matrix axes and steps. Unsupported or malformed input fails with a line-numbered parse error instead of a guess.
- **Pipeline map.** Jobs render on a canvas in topological waves, with dependency edges and the critical path highlighted. Job chips provide the keyboard and screen-reader path to the same per-job details.
- **Duration math.** The app calculates medians, p90 values, wall-clock share, a longest-path critical chain and queue time from a deterministic runner-slot simulation. The runner pool size is editable.
- **Cost model.** Billable minutes are rounded up per job and matrix combination, then priced through editable Linux, Windows and macOS runner rates. Runs per day and days per month drive the monthly projection, including a p90 variant.
- **Failure patterns.** Failure messages normalize into signatures, cluster across matrix combinations and separate retry-recovered flaky failures from hard failures. The most expensive failing jobs rank by burned billable minutes.
- **Savings bench.** Five deterministic rules price possible cache recovery, matrix splitting, path filtering, fail-fast cancellation and timeout caps. Every proposal carries its assumptions, and the total is labeled an upper bound because the rules overlap.
- **Optimizer bench.** The baseline pipeline races five deterministic presets on one seeded Monte Carlo run of 512 trials. Rows report median critical-path wall time, p95 flaky-retry wall time, expected billable minutes, cost per run, bottleneck stage and wall minutes saved per dollar.
- **Health and what-if analysis.** A composite health score, bottleneck tables and an exact runner-pool sweep show how wall time and queue minutes change across pool sizes.
- **Telemetry and sharing.** Exports include a signed JSON envelope, a formula-safe CSV and a Markdown brief. The signed JSON carries a pure-JavaScript SHA-256 integrity digest over canonical JSON, with an in-page replay verifier. The current scenario can also be copied into a `#ci=` bookmark link.
- **In-page self-tests.** The page can run deterministic checks for SHA-256 known answers, DAG ordering and cycle detection, critical-path invariants, optimizer determinism, CSV escaping, tamper detection and scenario bookmarking.

## Run it offline

No install is needed. From this folder, serve the static files locally.

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000/`.

The application itself makes no network calls. Its Content-Security-Policy includes `connect-src 'none'`, and all computation happens in the browser.

## Test it

The test suite uses Node's built-in runner and needs no package install.

```sh
node --test --test-concurrency=1
```

`npm test` is also available and runs the same `tests/` suite.

Measured with Node v26.13.1, the exact result is **383 tests, 383 passed, 0 failed, 0 skipped** across seventeen `node:test` files. Coverage includes the YAML parser, workflow validation, matrix expansion, topological waves, slot simulation, critical paths, cost rounding, cache accounting, failure clustering, savings rules, health scoring, the DAG engine, optimizer presets, SHA-256 known-answer vectors, canonical JSON, signed-export tamper detection, CSV and Markdown reports, scenario bookmarking, DOM wiring and regression contracts.

## Architecture

| Path | Role |
| --- | --- |
| `index.html` | Single-page application shell, panels, controls and Content-Security-Policy |
| `tokens.css` | Design tokens |
| `styles.css` | Responsive visual system |
| `js/yaml.js` | Handwritten YAML subset parser with line-numbered errors |
| `js/model.js` | Workflow validation, needs graph, topological waves and matrix expansion |
| `js/duration.js` | Quantiles, unit statistics, queue simulation and critical-path math |
| `js/cost.js` | Runner rates, billable minutes, monthly projection and cache accounting |
| `js/failures.js` | Failure signature normalization, clustering, flakiness and cost ranking |
| `js/savings.js` | Five priced savings rules and their assumptions |
| `js/insights.js` | Health score, bottleneck ranking and runner-pool sweep |
| `js/dag.js` | Generic DAG validation, topological sort, cycle detection and critical path |
| `js/optimizer.js` | Optimization presets and seeded Monte Carlo comparison |
| `js/telemetry.js` | SHA-256, canonical JSON, export envelopes, scenario codec and self-tests |
| `js/fixtures.js` | Two invented workflows and their invented run histories |
| `js/graph.js` | Canvas pipeline map renderer |
| `js/app.js` | DOM wiring, controls, rendering, exports and bookmark restoration |
| `tests/` | Seventeen offline `node:test` files |
| `scripts/` | Local static server plus DOM and browser audit helpers |

## Honest limits

- Both bundled workflows and their run histories are synthetic. They are labeled as invented in the interface and in `js/fixtures.js`.
- A pasted workflow has no run history. Duration falls back to stated per-step estimates, while history-driven panels such as failures and savings show empty states.
- The YAML parser is intentionally a subset, not a complete YAML or GitHub Actions implementation. Block scalars, flow mappings, anchors, aliases, multiple documents, `matrix.include`, `matrix.exclude`, reusable workflows, containers, services and outputs are outside the supported subset.
- The failure analyzer consumes structured fixture attempt records. It does not parse raw GitHub log files directly.
- The queue model is a deterministic longest-first list-scheduling simulation. It is explainable, but it is not GitHub's real hosted-runner queue.
- Cost output uses whole-minute billing at editable runner-rate presets. Real invoices can differ because of plan inclusions, billing-rule changes, storage, artifacts or other metered usage.
- Savings and optimizer numbers are model estimates with stated assumptions. They are not measurements of a real repository.
- The SHA-256 envelope is an integrity digest for tamper evidence. It is not a cryptographic proof of authorship because it uses no secret signing key.
- PipelinePulse has no live GitHub API integration and does not fetch repository, workflow or runner data.

## License

MIT. See `LICENSE`.
