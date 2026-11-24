# PipelinePulse notes

A CI pipeline health and cost studio for the Syntax Summit hackathon (DevOps and AI/ML themes). Static single page app: vanilla HTML, CSS and JavaScript, zero dependencies, GitHub Pages deployable. Built by Aariv Patel.

## What was built

Open `index.html` and the studio runs entirely in the page. Pick one of two synthetic fixtures or paste any GitHub Actions style workflow into the textarea, then read five panels:

1. **Pipeline map.** The job graph drawn on a canvas, one column per topological wave, hairline dependency edges, the critical path in the signal green accent with a slow pulse traveling it while the page rests. Clicking a node or the job chips below (the keyboard and screen reader path) selects a job and opens its detail: needs, matrix combinations, steps, median and p90, queue estimate, billable minutes and failure rate.
2. **Duration math.** Per job median, p90, queue estimate, wall clock and share of the run. Queue time comes from a discrete slot simulation: waves run in topological order, each matrix combination is an independent unit, units schedule longest first onto an editable runner pool (default 20), each unit pays a stated bootstrap allowance. The critical path is the longest chain of job medians through the needs graph and equals the simulated wall clock when nobody queues.
3. **Cost model.** Billable minutes per job per matrix combination (whole minutes, rounded up, the way per job billing works) priced from an editable rate table preset to the public hosted runner list prices (Linux 0.008, Windows 0.016, macOS 0.08 dollars per minute). Runs per day and days per month are editable and drive the monthly projection, with a p90 variant as an upper bound. Cache hit rate, misses per run, median seconds saved on a hit and miss exposure per run are computed from the fixture history.
4. **Failure patterns.** A deterministic analyzer over the fixture run logs. Failure messages normalize into signatures (numbers, hashes and casing collapse), so one recurring error stays one cluster even across matrix combinations. Retry recoveries inside a run separate flaky clusters from hard ones and produce a per job flakiness score. Failed attempts rank as the most expensive failing jobs by burned billable minutes.
5. **Savings bench.** Five rules turn the same history into priced proposals: recover cache misses, split the slowest matrix combination (wall clock falls, runner spend rises slightly, both stated), skip jobs whose watched paths were untouched, fail fast matrices that keep spending after a sibling fails, and cap hung tails with a timeout. Every suggestion is labeled an estimate and carries its assumptions; the total is explicitly an upper bound because the rules overlap.
6. **Optimizer bench.** The baseline pipeline races five deterministic optimization presets - matrix sharding x4, dependency cache hit, selective path-filter triggers, fail-fast reordering and a combined turbo - on one seeded Monte Carlo (`mulberry32`, seed 0xC0FFEE, one flake draw per unit per trial). Each row reports the median critical-path wall, the p95 flaky-retry wall, expected billable minutes and cost per run, the bottleneck stage on the critical path, and wall minutes saved per dollar of runner spend. Sharding is only adopted on units where it does not slow down, path filters never claim wall gains, and fail-fast's cancel credit is stated plainly, so the bench is honest about cost-increase tradeoffs.
7. **Signed telemetry and exports.** The measured state signs as a pure-JavaScript SHA-256 envelope (`pipelinepulse-signed/1` over a canonical JSON payload) downloadable as JSON, a CSV-safe optimization table, or a Markdown brief; an in-page verifier replays the digest and reports claimed-versus-recomputed hashes on any edit. The whole scenario (fixture, pool, cadence, rates) bookmark-links itself into `#ci=`, and a Run self-tests panel proves the FIPS 180-4 vectors, topological sort, cycle detection, the critical-path bound invariant, preset non-worsening, CSV escaping, tamper detection and Monte Carlo reproducibility live in the page.

The YAML subset parser is hand written in `js/yaml.js`: block mappings and sequences (at a deeper or equal indent), mapping items in sequences, inline arrays with nesting, quoted strings, numbers, booleans, null, comments and document markers. It refuses rather than guesses: tabs in indentation, missing colons, duplicate keys, unclosed quotes or arrays, block scalars, flow mappings, anchors and aliases, and stray indentation all come back as `ParseError` with a 1-based line number and a recovery hint. Workflow semantics (unknown needs, cycles, missing runs-on or steps, matrix.include, non array matrix axes) are validated in `js/model.js` with the same error shape. Tolerated unknown keys surface as warnings, for example the fixture's deliberate `if:` on docs-deploy.

With no run history (a pasted workflow), durations fall back to a stated per step estimate, costs still compute, and the history driven panels show honest empty states.

## Tests

Run with Node 18 or newer, no installs:

```
node --test tests/
```

Exact results on this machine (Node v26.8.1): **379 tests, 379 passing, 0 failing, 0 skipped, about one second total** (budget: under 30 seconds), across sixteen files:

- `tests/yaml.test.js`: 24 tests. Parser coverage: structures, scalar types, quoting and escapes, inline and block arrays, both sequence indent styles, mapping items in sequences, comments, document markers, and thirteen distinct error classes across eleven rejection tests, all with line numbers.
- `tests/pipeline.test.js`: 19 tests. Model validation (unknown needs, cycles, self needs, missing runs-on or steps, matrix.include), matrix expansion, waves, quantiles, unit statistics from the fixture, the fallback estimator, the slot simulation (no queue at pool 20, queue at pool 1, monotonicity in pool size, determinism) and the critical path.
- `tests/model-extra.test.js`: 25 tests. Deeper model and waves edge cases.
- `tests/cost.test.js`: 9 tests. Runner kind mapping, whole minute rounding, per combination pricing, sum invariants, p90 bounds, rate edits flowing through, monthly projection, and cache accounting.
- `tests/failures.test.js`: 12 tests. Signature normalization, clustering across combinations, retry recovery versus hard failures, flakiness bounds, expensive failing ranking, failure rates counting runs not attempts, cancelled attempts, and empty histories.
- `tests/savings.test.js`: 10 tests. Glob matching, every rule firing on the fixture, estimate math checked against hand computed values, the critical path gating of the split rule, fail-fast gating, upper bound totals, and an empty history producing an empty bench.
- `tests/insights.test.js`: 27 tests. Health score, bottleneck detection, pool sweep and CSV helpers.
- `tests/dag.test.js`: 38 tests. Generic DAG engine: validation errors, topological order and depths, two and three node cycles, disconnected components, waves, exact critical paths, and the bounds invariant on seeded generated DAGs.
- `tests/optimizer.test.js`: 46 tests. mulberry32 determinism and spread, flake probability measurement, scenario building, every preset transform (shard adoption guard, cache floor, skip probabilities, fail-fast flags), the non-worsening invariant, honest cost tradeoffs, determinism across calls, bottleneck identification and minutes-per-dollar math.
- `tests/telemetry.test.js`: 52 tests. UTF-8 encoding, FIPS 180-4 SHA-256 known answers plus cross-verification against node:crypto on unicode and block boundaries, canonical JSON, sign/verify round trips, every tamper class, the URL-safe base64 codec and the scenario encoder with its clamps and rejections.
- `tests/report.test.js`: 18 tests. Telemetry report shape, CRLF-terminated formula-safe CSV, the Markdown brief, and signed-envelope verification end to end.
- `tests/selftests.test.js`: 14 tests. The in-page self-test battery's shape, coverage and repeatability.
- `tests/regressions.test.js`: 13 tests. Earlier pinned regressions.
- `tests/pass2-regression.test.js`: 27 tests. Second-pass contract tests including the CSP framing directive.
- `tests/pass3-regression.test.js`: 19 tests. Third-pass contracts: CSP directives, module load order, optimizer DOM ids, app wiring, styling hooks and the untouched video directory.
- `tests/wiring-and-edges.test.js`: 26 tests. DOM wiring and edge-case coverage.

All tests run offline in about a second and touch no network.

## Honest caveats

- **All data is synthetic and written by hand.** The two fixture workflows and the 16 and 6 run histories are invented to exercise the analyzers deterministically. They are clearly labeled in the page, in the fixtures file, and in the panel copy.
- **The failure analyzer reads fixture attempt records, not raw GitHub log files.** A real integration would parse log text into the same message field; the clustering, flakiness and cost math already operate on that shape.
- **Duration statistics include failed attempts' minutes**, since failed attempts burn real runner time; this makes medians slightly pessimistic on jobs that fail early.
- **The queue model is a list scheduling simulation**, not GitHub's real queue. It is deterministic and explainable (longest first, earliest free slot, stated bootstrap) but real hosted runner queuing depends on plan concurrency, runner availability and job ordering that the model does not know.
- **Costs assume whole minute billing per job per combination** at the standard hosted runner rates preset in the UI. Real invoices depend on plan inclusions, per minute rounding changes, and any paid storage or artifacts, which the model does not cover. Every rate and cadence input is editable.
- **Savings numbers are estimates with stated assumptions, not measurements.** The cache rule treats saved seconds on hits as the price of a miss and assumes misses are fully avoidable; the path filter rule proposes watch patterns that are not in the workflow and counts only the job's own minutes (downstream savings uncounted); the split rule assumes two equal shards plus a stated overhead; the timeout rule assumes runs past the cap are hung and that a retry lands near the median. The bench total says in the page that the rules overlap and it is an upper bound.
- **No browser was opened during this build** (a hard constraint of the working setup), so visual verification was done by computed contrast ratios on the token palette (all text pairs pass WCAG AA, component boundaries pass 3:1), an id cross-check between the markup and the wiring, syntax checks on every script, and data path smokes of both fixtures, a custom paste and an error case. The canvas renderer is exercised by review and the shared math is tested, but no screenshot was captured.
- `strategy.matrix.include` and `.exclude`, reusable workflows, containers, services, outputs, and block scalars are outside the subset by design and produce clear parse errors or warnings rather than silent misreads.

## Devpost bullets

- A hand written YAML subset parser with line numbered, recovery oriented errors: tabs, duplicate keys, unclosed arrays, block scalars and matrix.include all refuse loudly instead of guessing, so editing the workflow in the textarea feels like a tool, not a demo.
- Real pipeline math, not vibes: topological waves, a longest path critical chain, and a deterministic slot simulation that turns an editable runner pool into visible queue time, with whole minute per combination billing on top.
- Failure analysis that clusters by normalized error signature across matrix combinations, separates flaky retry recoveries from hard failures, and ranks failing jobs by the billable minutes they burned.
- A savings bench where every suggestion carries its number and its assumptions in the same view, including one rule that honestly reports a cost increase (matrix splitting trades a little runner spend for faster feedback).
- A DAG-aware optimizer bench scoring five deterministic presets on one seeded Monte Carlo: critical-path wall, p95 flaky-retry wall, billable cost, bottleneck stage, and wall minutes saved per dollar of runner spend, beside a pure-JS SHA-256 signed telemetry export with in-page tamper replay and `#ci=` scenario bookmarking.
- Zero dependencies, zero network, zero build step: one HTML file and plain script files, 379 passing tests in about a second, deployable by dropping the folder on GitHub Pages.

## Layout of this folder

```
index.html        the studio, one page
tokens.css        locked design tokens (colors, type, spacing, motion)
styles.css        the whole visual system, terminal telemetry direction
js/yaml.js        YAML subset parser
js/model.js       workflow validation, needs graph, waves, matrix expansion
js/duration.js    quantiles, unit statistics, slot simulation, critical path
js/cost.js        rate table, billable minutes, monthly projection, cache stats
js/failures.js    signature normalization, clustering, flakiness, ranking
js/savings.js     the five priced rules and the bench
js/insights.js    health score, bottleneck ranking, pool sweep, CSV helpers
js/dag.js         generic DAG engine: topo sort, cycle detection, critical path, bounds
js/optimizer.js   five presets, seeded mulberry32 Monte Carlo, billed-minute model
js/telemetry.js   pure-JS SHA-256, canonical signing, scenario codec, exports, self-tests
js/fixtures.js    the two synthetic workflows and run histories
js/graph.js       canvas pipeline map with the critical path pulse
js/app.js         DOM wiring, controls, rendering
scripts/dom-smoke.js       stubbed DOM wiring smoke (25 checks)
scripts/serve.mjs          ephemeral CSP-mirroring static server for audits
scripts/browser-check.mjs  zero-dep CDP headless Chromium audit (33 checks)
tests/            sixteen node:test files, 379 tests, 0 failures
```

## Refinement pass 2026-10-24

- Wiring proof. New `scripts/dom-smoke.js` loads the real markup into a minimal DOM stub, runs the nine shipped scripts in order with a stubbed 2d canvas context and a pumped requestAnimationFrame clock, and drives init, ninety pulse frames, the fixture swap, job chip selection, a pasted workflow edit, and a parse error. 25 checks pass, so the init path and each flow execute without throwing. The HTML has no duplicate ids and every id app.js references resolves.
- Fixed. The page shipped no Open Graph tags; og:title, og:description, and og:type are now in the head.
- Fixed. The theme color was #22262b while the page background token is oklch(0.17 0.008 247), which converts to about #0d1013. The meta now matches the real canvas color.
- Removed. The dead `.field select` selector: the fixture select is a sibling of its label rather than a child, so the rule never matched and rendering is unchanged.
- Accessibility. Label associations, the status live region, the visually hidden table captions, the canvas aria-label, and the focus styles were rechecked. Contrast computed from the converted tokens: every text pair is above 4.5, the lowest being muted on surface 2 at 4.97.
- Motion. The pulse already pauses off screen through the IntersectionObserver, on hidden tabs through visibilitychange, and under reduced motion; the wordmark breathe is disabled by the reduced motion block, so nothing needed changing.
- Copy and overflow. No em or en dashes, no emoji, no uppercase transforms. Tables scroll inside their own wrappers, so the page does not overflow at 320 px.
- Risk left as is. The graph reads computed custom property colors and hands them to canvas fillStyle. A browser old enough to reject oklch there would fail the stylesheet too, and graph.js carries hex fallbacks for exactly that path.
- Tests: 73 before the pass, 73 after, all passing. Smoke: 25 checks.

## Refinement pass 2026-11-22

- Fixed. The CSP meta tag omitted `frame-ancestors 'none'`, breaking the clickjacking contract the regression suite pins (M9). Root cause: the policy ended at `base-uri 'none'`; the directive is now present. Chrome logs an unavoidable spec notice that a meta element cannot deliver frame-ancestors, so the HTTP CSP header carries it for real in `scripts/serve.mjs` and the existing JavaScript frame buster stays as the in-page enforcement.
- Added. `js/dag.js`, a generic DAG engine (validation, topological sort with depths, exact cycle member reporting, waves, earliest-finish critical path, and the lower-bound-versus-total bounds invariant) that backs the optimizer and the self-tests.
- Added. `js/optimizer.js`, the optimizer bench: baseline plus five presets evaluated on one seeded Monte Carlo (mulberry32 at seed 0xC0FFEE, 512 trials, one flake draw per unit). Rows report median and p95 flaky wall, expected billable minutes and cost, the dominating bottleneck stage, minutes saved and minutes saved per dollar. Sharding is adopted only where it does not slow a unit; path filters save billed minutes without claiming wall gains; fail-fast retries overlap siblings with cancel credit stated.
- Added. `js/telemetry.js`, pure-JavaScript SHA-256 (verified against the FIPS 180-4 vectors and node:crypto in tests), canonical-JSON signing envelopes, a URL-safe base64 scenario codec behind `#ci=` bookmarking, formula-safe CSV and Markdown exports, in-page verify with claimed-versus-recomputed hash reporting, and a 16-check self-test battery.
- Added. `scripts/serve.mjs` and `scripts/browser-check.mjs`: an ephemeral CSP-mirroring server plus a zero-dependency CDP audit that drives real headless Chromium at 1440x900 and 390x844 with real pointer events - 33 checks covering no console errors, no uncaught page errors, no external requests, no horizontal overflow, optimizer rows, signed exports, tamper replay, the self-test panel and hash restore. The original no-browser caveat is now superseded for the audited surface.
- Tests: 191 before the pass (one failing CSP regression), 379 after, all passing. Smoke: 25 stub checks plus 33 real-browser checks.
