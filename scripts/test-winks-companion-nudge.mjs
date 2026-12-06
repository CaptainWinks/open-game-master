// The named companion beat (winks fork, DM_COMPANION_PLAY=1,
// src/lib/dm/companion-nudge.ts): one companion who has not rolled lately is
// named with their best skills and characterId; none when all rolled.
import assert from "node:assert/strict";
import { register } from "node:module";

register("./lib/register-alias.mjs", import.meta.url);

const { pickNudgeCompanion, companionNudgeText } = await import("../src/lib/dm/companion-nudge.ts");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok: ${name}`);
}

const dorn = { id: "d1", name: "Dorn", skills: { athletics: 5, perception: 3, stealth: -1, sleight_of_hand: 0 } };
const mercia = { id: "m1", name: "Mercia", skills: { medicine: 5, insight: 5, religion: 2 } };

test("a companion who rolled lately is not named", () => {
  assert.equal(pickNudgeCompanion([dorn, mercia], ["m1", "hero"], "abc")?.id, "d1");
});

test("none when every companion rolled lately", () => {
  assert.equal(pickNudgeCompanion([dorn, mercia], ["d1", "m1"], "abc"), null);
  assert.equal(pickNudgeCompanion([], [], null), null);
});

test("the pick rotates with the newest roll", () => {
  const picks = new Set(["a", "b", "c", "d"].map((id) => pickNudgeCompanion([dorn, mercia], [], id)?.id));
  assert.deepEqual([...picks].sort(), ["d1", "m1"]);
  assert.equal(pickNudgeCompanion([dorn, mercia], [null], null)?.id, "d1");
});

test("the text names the companion, best skills and characterId, before the narration", () => {
  const text = companionNudgeText(dorn);
  assert.match(text, /Dorn \[d1\]/);
  assert.match(text, /best skills: Athletics \+5, Perception \+3, Sleight Of Hand \+0/);
  assert.match(text, /request_roll with characterId d1 now, before the narration/);
  assert.match(text, /Not in place of a player's own check or choice/);
});

console.log(`winks companion nudge: ${passed} tests passed`);
