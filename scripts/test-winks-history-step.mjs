// History start in steps (winks fork, DM_HISTORY_STEP_TOKENS): pure tests on
// src/lib/dm/winks-history-step.ts with src/lib/dm/context-budget.ts fitHistory.
import assert from "node:assert/strict";
import { suite } from "./lib/enforce-harness.mjs";
import { fitHistory } from "../src/lib/dm/context-budget.ts";
import { historyStepTokens, stepAnchorFrom, stepHistoryStart } from "../src/lib/dm/winks-history-step.ts";

const { test, finish } = suite("test-winks-history-step");

// 400 characters is 100 tokens at 4 characters a token.
const line = (id, gm) => ({ id, text: `${id} `.padEnd(400, "x"), gm });
const story = (count) => Array.from({ length: count }, (_, index) => line(`l${index}`, index % 2 === 1));
const fitAt = (entries, allowance, step) => stepHistoryStart(fitHistory(entries, allowance), entries, step);

await test("Off without DM_HISTORY_STEP_TOKENS: the fit is returned as it is.", () => {
  delete process.env.DM_HISTORY_STEP_TOKENS;
  assert.equal(historyStepTokens(), 0);
  const entries = story(30);
  const fit = fitHistory(entries, 1000);
  assert.equal(stepHistoryStart(fit, entries), fit);
  process.env.DM_HISTORY_STEP_TOKENS = "2048";
  assert.equal(historyStepTokens(), 2048);
  delete process.env.DM_HISTORY_STEP_TOKENS;
});

await test("Anchors fall every step: 100-token lines and a 500-token step give every fifth line.", () => {
  const entries = story(30);
  assert.equal(stepAnchorFrom(entries, 0, 500), 0);
  assert.equal(stepAnchorFrom(entries, 1, 500), 5);
  assert.equal(stepAnchorFrom(entries, 5, 500), 5);
  assert.equal(stepAnchorFrom(entries, 6, 500), 10);
  assert.equal(stepAnchorFrom(entries, 29, 500), -1);
});

await test("The history start stays put while new lines come in, then moves a whole step.", () => {
  const all = story(60);
  const starts = [];
  for (let count = 20; count <= 40; count += 1) {
    const entries = all.slice(0, count);
    const fit = fitAt(entries, 1000, 500);
    starts.push(entries.length - fit.kept.length);
    assert.ok(fit.tokens <= 1000, "never past the allowance");
    assert.ok(fit.tokens >= 500, "never more than a step under it");
    assert.equal(fit.dropped, entries.length - fit.kept.length);
  }
  // Without steps the start moves on every line (10, 11, 12, ...).
  assert.deepEqual([...new Set(starts)], [10, 15, 20, 25, 30]);
});

await test("Nothing changes when everything fits, or when the newest line was cut.", () => {
  const entries = story(5);
  const fit = fitHistory(entries, 10_000);
  assert.equal(stepHistoryStart(fit, entries, 500), fit);
  const long = [line("a", true), { id: "big", text: "y".repeat(20_000) }];
  const clipped = fitHistory(long, 100);
  assert.equal(stepHistoryStart(clipped, long, 500), clipped);
});

await test("A step that would leave no GM line keeps the fit.", () => {
  // The fit keeps lines 11 to 20; the next step point (15) would drop the
  // only GM line (11).
  const entries = Array.from({ length: 21 }, (_, index) => line(`p${index}`, index === 11));
  const fit = fitHistory(entries, 1000);
  assert.equal(entries.length - fit.kept.length, 11);
  assert.equal(stepHistoryStart(fit, entries, 500), fit);
});

finish();
