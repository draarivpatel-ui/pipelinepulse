# PipelinePulse Devpost Submission

**Live demo:** [https://aariv.xyz/pipelinepulse/](https://aariv.xyz/pipelinepulse/)

**Video demo:** [Watch the local demo video](video/demo.mp4)

## Inspiration

CI pipelines quietly convert waiting time into cost. The critical path, queue pressure, flaky retries, and runner billing are usually scattered across separate workflow views, which makes it hard to explain why feedback is slow or which optimization is worth trying first.

## What it does

PipelinePulse is a static browser studio for CI pipeline health and cost analysis. It loads two clearly labeled synthetic workflows or a pasted GitHub Actions style workflow, maps the dependency graph, computes critical-path and queue behavior, prices runner usage, clusters failure signatures, and ranks possible savings.

The one-click **Run 30s Judge Demo** button now opens the bottlenecked service CI fixture at a constrained runner baseline, selects the critical-path endpoint, marks the flakiest job, shades the recommended exact runner-pool sweep row, and returns a live wall-clock time-saved verdict without leaving the first screen.

The optimizer bench compares deterministic presets with a seeded Monte Carlo model and reports wall time, flaky-retry tail behavior, billable minutes, cost per run, bottlenecks, and minutes saved per dollar. Exports include a formula-safe CSV, a Markdown brief, and a signed JSON telemetry envelope with an in-page tamper replay verifier. A `#ci=` bookmark link preserves the current scenario.

## How we built it

The application is vanilla HTML, CSS, and JavaScript with no build step, package dependency, server component, or runtime network call. A handwritten YAML subset parser reads jobs, needs, runner labels, matrix axes, and steps. Unsupported input fails with a line-numbered parse error rather than a guess.

The analysis layer validates the needs graph, expands matrix combinations, calculates duration quantiles, simulates runner slots deterministically, rounds billable minutes per job and combination, normalizes failure signatures, and evaluates savings rules with stated assumptions. Pure-JavaScript SHA-256 and canonical JSON provide the export integrity digest.

## Challenges

The central challenge was honesty in a model. A pasted workflow has no run history, so history-driven panels need empty states rather than invented data. Savings rules overlap, so the total is labeled an upper bound. Matrix splitting can reduce wall time while increasing runner spend, and that tradeoff has to remain visible.

The parser created a second challenge. YAML is broad, but guessing would make the tool look smarter while producing wrong answers. PipelinePulse deliberately supports a documented subset and rejects tabs, duplicate keys, unclosed arrays, anchors, flow mappings, block scalars, and other unsupported forms with recovery-oriented errors.

## Accomplishments

- The complete studio runs offline as static files and makes no runtime network requests.
- The dependency graph, critical path, queue simulation, cost model, failure clusters, savings bench, and optimizer all recompute from the same editable source.
- The optimizer uses one seeded 512-trial Monte Carlo run, so results are deterministic and reproducible.
- Failure analysis separates retry-recovered flaky failures from hard failures and ranks jobs by burned billable minutes.
- The signed telemetry envelope can be verified and tampered with in the page, making the integrity mechanism inspectable rather than magical.
- The offline `node:test` suite covers parser behavior, workflow validation, simulation, cost rounding, reports, bookmarking, DOM wiring, and regression contracts.

## What we learned

Useful optimization advice needs assumptions next to the number. A cache estimate, path filter, shard split, fail-fast rule, or timeout cap can be misleading if presented as a guaranteed saving. We also learned that a smaller parser with explicit errors is more trustworthy than a broad parser that silently misreads input.

## What's next

The next step is real workflow history ingestion, either through exported data or a GitHub API integration, followed by raw log parsing for failure signatures. Broader YAML support, historical trend comparison, and validation against real runner invoices would make the model more useful while preserving its clear caveats.

## AI assistance disclosure

AI coding assistance was used during project refinement and documentation, including preparation of this submission copy. The maintainer reviewed, edited, and tested the final work.
