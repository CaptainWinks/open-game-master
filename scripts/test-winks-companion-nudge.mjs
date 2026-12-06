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

const dorn = {
  id: "d1",
  name: "Dorn",
  skills: [
    { label: "Athletics", bonus: 5 },
    { label: "Perception", bonus: 3 },
    { label: "Stealth", bonus: -1 },
    { label: "Sleight of Hand", bonus: 0 },
  ],
};
const mercia = { id: "m1", name: "Mercia", skills: [{ label: "Medicine", bonus: 5 }] };

test("the first quiet companion in party order is named", () => {
  assert.equal(pickNudgeCompanion([dorn, mercia], [null, "hero"])?.id, "d1");
});

test("a companion who rolled lately is passed over for the next one", () => {
  assert.equal(pickNudgeCompanion([dorn, mercia], ["d1", "hero"])?.id, "m1");
});

test("none when every companion rolled lately", () => {
  assert.equal(pickNudgeCompanion([dorn, mercia], ["d1", "m1"]), null);
  assert.equal(pickNudgeCompanion([], []), null);
});

test("the text names the companion, best skills and characterId, before the narration", () => {
  const text = companionNudgeText(dorn);
  assert.match(text, /Dorn \[d1\]/);
  assert.match(text, /best skills: Athletics \+5, Perception \+3, Sleight of Hand \+0/);
  assert.match(text, /request_roll with characterId d1 now, before the narration/);
  assert.match(text, /Not in place of a player's own check or choice/);
});

console.log(`winks companion nudge: ${passed} tests passed`);
