---
name: tdd
description: Test-driven development. Use when the user wants to build features or fix bugs, mentions "tdd", or wants integration tests.
---

# Test-Driven Development

TDD is the red → green loop. This skill is the reference that makes that loop produce tests worth keeping: what a good test is, where tests go, the anti-patterns, and the rules of the loop. Every section applies on every cycle — consult them before and during the loop, not after.

When exploring the codebase, read `context.md` (if it exists) so test names and interface vocabulary match the project's domain language, and respect ADRs in the area you're touching.

## What a good test is

Tests verify behavior through public interfaces, not implementation details. Code can change entirely; tests shouldn't. A good test reads like a specification — "user can checkout with valid cart" tells you exactly what capability exists — and survives refactors because it doesn't care about internal structure.

See [tests.md](tests.md) for examples, [mocking.md](mocking.md) for mocking guidelines, and [interface-design.md](interface-design.md) for interface design guidelines.

## Seams — where tests go

A **seam** is the public boundary you test at: the interface where you observe behavior without reaching inside. Tests live at seams, never against internals.

**Test only at pre-agreed seams.** Before writing any test, write down the seams under test and confirm them with the user. No test is written at an unconfirmed seam. You can't test everything — agreeing the seams up front is how testing effort lands on the critical paths and complex logic instead of every edge case.

Ask: "What's the public interface, and which seams should we test?"

## Anti-patterns

- **Implementation-coupled** — mocks internal collaborators, tests private methods, or verifies through a side channel (querying the database instead of using the interface). The tell: the test breaks when you refactor but behavior hasn't changed.
- **Tautological** — the assertion recomputes the expected value the way the code does (`expect(add(a, b)).toBe(a + b)`, a snapshot derived by hand the same way, a constant asserted equal to itself), so it passes by construction and can never disagree with the code. Expected values must come from an independent source of truth — a known-good literal, a worked example, the spec.
- **Horizontal slicing** — writing tests for the whole feature before implementing any behaviour. Finish one vertical slice before deciding what the next needs.

## Rules of the loop

- **One slice at a time.** Default to one test per cycle. If repository instructions allow batching, group cases for one behaviour at one agreed seam that need the same change. For example, test several invalid quantities together; test payment failure separately.
- **Red before green.** Run the selected tests before implementation. Confirm each new regression test fails for the expected reason. A test that already passes does not reproduce the defect. Make the smallest change that satisfies the slice, then rerun the same tests and confirm they ran and passed.
- **Refactoring is not part of the loop.** It belongs to the review stage, not the red → green implementation cycle.
