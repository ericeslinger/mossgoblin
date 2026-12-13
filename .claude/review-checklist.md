# Review checklist: what is specific to this repo

Read by the shared review agent (`house-style:pr-review`) at the PR
head, on top of its own checklist and `CLAUDE.md`. Only what is true of
this repo alone belongs here; a lesson the other repos need goes to
`ericeslinger/claude-skills`.

## Read as well

- `DESIGN.md` and `QUESTIONS.md` wherever the diff touches a decided or
  open question.

## Invariants, one by one (`CLAUDE.md` has the reasons)

Every invariant in `CLAUDE.md` is checked. The ones a diff most easily
breaks without saying so:

- No backend switch.
- Owner-only rules; a rules change has a rules test in
  `packages/rules-tests`; the `isValid*` validators are generated,
  never edited by hand.
- Nothing in capture waits on the network or on auth.
- Claude-facing tools keep Eric's prose verbatim and archive rather
  than delete.
- No emulator-only code reachable from the functions entry.
- No devDependencies in `packages/functions/package.json`.
- No deployment named in code or config.
- An MCP tool change moves `INSTRUCTIONS`, the DESIGN.md tool table and
  `.claude/skills/garden-this` in the same change.
- Web or feed text reaching a model is labelled `fromWeb`, and a model
  reading a page unasked has no tools.
- New Firestore access goes through `DB`; new structured data is
  declared in the records registry.

## Gates and tests

- A code PR reports both `npm run gate` and `npm run e2e` green on its
  head sha.
- Journeys never drive the Google popup.

## Prose

- No em-dashes. Wrapped near 75 columns.
