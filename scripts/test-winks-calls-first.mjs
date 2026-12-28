// Calls first, narration last (winks fork, DM_CALLS_BEFORE_NARRATION=1,
// src/lib/dm/prompt.ts callsBeforeNarration): Claude Sonnet 5.5 hides the
// text it writes ahead of a tool call, so the DM is told to make its calls
// first and narrate last, and never to call request_player_input in a fight.
// Off, the rules and the tool read as upstream wrote them.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-calls-first-"));
process.env.SQLITE_DB_PATH = path.join(dir, "test.sqlite");
process.env.DB_ENCRYPTION_KEY = randomBytes(32).toString("hex");
register("./lib/register-alias.mjs", import.meta.url);

const { buildDmSystem, CALLS_BEFORE_NARRATION_RULE } = await import("../src/lib/dm/prompt.ts");
const { THIS_TURN_HEADING } = await import("../src/lib/prompt-boundary.ts");
const { dmTurnTools } = await import("../src/lib/dm/turn-tools.ts");
const { createUser } = await import("../src/lib/db/users.ts");
const { createCampaign, getCampaignById } = await import("../src/lib/db/campaigns.ts");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok: ${name}`);
}

const lead = createUser(`lead${randomBytes(3).toString("hex")}`, "x", { isAdmin: true });
const campaign = getCampaignById(
  createCampaign(lead.id, { title: "Calls", description: "A road.", theme: "a road", maxPlayers: 2, startingLevel: 1, difficulty: "normal", gameSettings: { ttsEnabled: false } }).id,
);
const inputTool = (tools) => tools.find((tool) => tool.function?.name === "request_player_input");

await test("off: the rules and request_player_input are upstream's", () => {
  delete process.env.DM_CALLS_BEFORE_NARRATION;
  assert.ok(!buildDmSystem(campaign, []).includes(CALLS_BEFORE_NARRATION_RULE), "no calls-first rule");
  assert.match(inputTool(dmTurnTools(campaign, false, false, false)).function.description, /Narrate first, then call it/);
});

await test("on: the rule stands in the cached rules, ahead of the turn heading", () => {
  process.env.DM_CALLS_BEFORE_NARRATION = "1";
  const system = buildDmSystem(campaign, []);
  const at = system.indexOf(CALLS_BEFORE_NARRATION_RULE);
  assert.ok(at >= 0, "the rule is there");
  assert.ok(at < system.indexOf(THIS_TURN_HEADING), "with the rules that change only with the settings");
});

await test("on: request_player_input asks for the calls first and never in a fight, in and out of a fight", () => {
  for (const inFight of [false, true]) {
    const tool = inputTool(dmTurnTools(campaign, inFight, false, false));
    assert.ok(tool, "still offered");
    assert.ok(!/Narrate first/.test(tool.function.description), "no narrate-first");
    assert.match(tool.function.description, /before any narration/);
    assert.match(tool.function.description, /Never call it in a fight/);
    assert.deepEqual(tool.function.parameters.required, ["characterIds"], "same arguments");
  }
  delete process.env.DM_CALLS_BEFORE_NARRATION;
});

try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch {}
console.log(`winks calls first: ${passed} tests passed`);
