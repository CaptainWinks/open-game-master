// Companions that play like party members (winks fork, DM_COMPANION_PLAY=1,
// src/lib/dm/prompt.ts companionPlay): on, the companion rules invite their
// checks, spells, a share of the spotlight and ideas in their voice, and keep
// "never make the party's decisions". Off, the rules read as upstream wrote them.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-companion-play-"));
process.env.SQLITE_DB_PATH = path.join(dir, "test.sqlite");
process.env.DB_ENCRYPTION_KEY = randomBytes(32).toString("hex");
register("./lib/register-alias.mjs", import.meta.url);

const { companionRules, COMPANION_PLAY_RULES } = await import("../src/lib/dm/prompt.ts");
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
  createCampaign(lead.id, { title: "Party", description: "A road.", theme: "a road", maxPlayers: 2, startingLevel: 1, difficulty: "normal", gameSettings: { ttsEnabled: false } }).id,
);

await test("off: upstream's supporting-cast line, no companion play rules", () => {
  delete process.env.DM_COMPANION_PLAY;
  for (const mode of ["full", "guests"]) {
    const rules = companionRules(campaign, mode);
    assert.match(rules, /They are supporting cast: they advise, banter, and fight, but never make the party's decisions, never outshine the players/);
    assert.ok(!rules.includes(COMPANION_PLAY_RULES));
  }
});

await test("on: companions check, cast, share the spotlight and offer ideas; players still decide", () => {
  process.env.DM_COMPANION_PLAY = "1";
  for (const mode of ["full", "guests"]) {
    const rules = companionRules(campaign, mode);
    assert.ok(rules.includes(COMPANION_PLAY_RULES), "the rules are in");
    assert.ok(!/never outshine the players/.test(rules), "supporting-cast line replaced");
    assert.match(rules, /request_roll and their characterId/);
    assert.match(rules, /roll it, do not narrate it as a success/, "uncertain companion deeds are rolled");
    assert.match(rules, /BEFORE you write any narration/, "companion deeds are decided while tools can still be called");
    assert.match(rules, /never make the party's decisions and never speak for a player character/);
    assert.match(rules, /The players still choose/);
    assert.match(rules, /In combat, on a companion's initiative turn/, "the rest of upstream's rules stay");
  }
  delete process.env.DM_COMPANION_PLAY;
});

try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch {}
console.log(`winks companion play: ${passed} tests passed`);
