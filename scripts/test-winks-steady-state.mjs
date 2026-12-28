// The game state around the history as our table sends it (Claude behind a
// proxy, DM_MOMENT_AFTER_HISTORY=1). Since v0.50 upstream parts the state
// itself for a narrator that keeps a prompt's start (prompt.ts momentApart):
// a fight's rules and what stands go ahead of the history, word for word the
// same from turn to turn, and the clock, the place and what the sheets have
// moving come after it. DM_STEADY_STATE=1 (winks fork) sends the facts, the
// world's arcs and the enemy picks after it too.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-steady-state-"));
process.env.SQLITE_DB_PATH = path.join(dir, "test.sqlite");
process.env.DB_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.OPENAI_COMPAT_CONTEXT = "131072";
process.env.DM_THINKING = "0";
process.env.DM_TURN_WARMUP = "0";
process.env.DM_MOMENT_AFTER_HISTORY = "1";
process.env.DM_STEADY_STATE = "1";
register("./lib/register-alias.mjs", import.meta.url);

const { THIS_MOMENT_HEADING, THIS_TURN_HEADING } = await import("../src/lib/prompt-boundary.ts");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok: ${name}`);
}

const requests = [];
let script = [];
const isDmCall = (body) => Array.isArray(body.tools) && body.tools.length > 5;
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    if (req.url.startsWith("/props")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ default_generation_settings: { n_ctx: 131_072 } }));
      return;
    }
    if (req.url.endsWith("/v1/models")) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ id: "fake" }] }));
      return;
    }
    if (!req.url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push(body);
    const dm = isDmCall(body);
    const next = dm ? (script.shift() ?? { content: "The road winds on. What do you do?" }) : { content: "[]" };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const delta = next.call
      ? { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: next.call, arguments: JSON.stringify(next.args ?? {}) } }] }
      : { content: next.content };
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: next.call ? "tool_calls" : "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

const { createUser } = await import("../src/lib/db/users.ts");
const { createCampaign, getCampaignById, setCampaignStatus, updateStorySettings, allocateSeq } = await import("../src/lib/db/campaigns.ts");
const { createSheet, listSheets, patchSheet } = await import("../src/lib/db/sheets.ts");
const { createSheetSchema } = await import("../src/lib/schemas/sheet.ts");
const { insertCampaignMessage } = await import("../src/lib/db/messages.ts");
const { getDmTurn, getLatestDmTurnId, listRecentDmTurns } = await import("../src/lib/db/dm-turns.ts");
const { insertFact } = await import("../src/lib/db/facts.ts");
const { startDmTurn } = await import("../src/lib/dm/turn.ts");
const { dmQueueDepth, enqueueDmJob } = await import("../src/lib/dm/queue.ts");
const { getActiveEncounter } = await import("../src/lib/db/encounters.ts");

async function playTurn(campaignId) {
  let own = null;
  await enqueueDmJob(campaignId, async () => {
    const before = new Set(listRecentDmTurns(campaignId, 200).map((turn) => turn.id));
    await startDmTurn(campaignId);
    own = listRecentDmTurns(campaignId, 200).find((turn) => !before.has(turn.id) && turn.actor === "ai")?.id ?? null;
  }, { kind: "turn" });
  while (dmQueueDepth(campaignId) > 0) {
    await enqueueDmJob(campaignId, async () => {});
  }
  return getDmTurn(own ?? getLatestDmTurnId(campaignId));
}

const lead = createUser(`lead${randomBytes(3).toString("hex")}`, "x", { isAdmin: true });
const campaign = (() => {
  const made = createCampaign(lead.id, { title: "Steady", description: "A road.", theme: "a road", maxPlayers: 2, startingLevel: 1, difficulty: "normal", gameSettings: { ttsEnabled: false } });
  updateStorySettings(made.id, { textProvider: "custom", customBaseUrl: baseUrl, customModel: "fake", imageGenerationEnabled: false, autoImages: false });
  setCampaignStatus(made.id, "active");
  const sheet = createSheet(made.id, lead.id, 1, createSheetSchema.parse({
    name: "Bram", race: "human", class: "fighter", abilities: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 }, maxHp: 300, ac: 16,
    hitDice: { die: "d10", total: 1, spent: 0 },
    proficiencies: { saves: ["str", "con"], skills: ["athletics"], languages: ["common"], tools: [], armor: [], weapons: [] },
  }));
  patchSheet(sheet.id, { maxHp: 300, currentHp: 300 });
  insertCampaignMessage({ campaignId: made.id, seq: allocateSeq(made.id), authorType: "player", userId: lead.id, characterId: sheet.id, content: "Bandits leap from the ditch! I draw my sword." });
  return getCampaignById(made.id);
})();

const FIGHT_OPENING = "Combat rules (an encounter is active):";
const isMoment = (message) => message.role === "user" && typeof message.content === "string" && message.content.includes(THIS_MOMENT_HEADING);
const fightOf = (body) => body.messages[1];
const standingOf = (body) => body.messages[2];
const momentOf = (body) => body.messages.find(isMoment);

async function playerTurn(line) {
  const bram = listSheets(campaign.id)[0];
  insertCampaignMessage({ campaignId: campaign.id, seq: allocateSeq(campaign.id), authorType: "player", userId: lead.id, characterId: bram.id, content: line });
  script = [{ content: "The bandit circles, wary." }];
  requests.length = 0;
  const turn = await playTurn(campaign.id);
  assert.equal(turn.status, "done", `the turn finished (${turn.status}): ${turn.error ?? ""}`);
  return requests.filter(isDmCall)[0];
}

await test("a fight opens", async () => {
  script = [{ call: "start_encounter", args: { enemies: [{ monster: "bandit" }, { monster: "bandit" }] } }, { content: "Steel rings as two bandits close in." }];
  requests.length = 0;
  const turn = await playTurn(campaign.id);
  assert.equal(turn.status, "done", `the opening finished (${turn.status}): ${turn.error ?? ""}`);
  assert.ok(getActiveEncounter(campaign.id), "the fight is on");
});

let standing = "";
await test("the fight's rules and the standing state come before the history, the sheets and the clock after it", async () => {
  const first = await playerTurn("I swing my longsword at the nearest bandit.");
  const held = standingOf(first);
  assert.equal(held.role, "user");
  assert.ok(held.content.startsWith(THIS_TURN_HEADING), "the standing state's message follows the rules");
  assert.ok(fightOf(first).content.includes(FIGHT_OPENING), "the fight's rules just ahead of it");
  assert.ok(!held.content.includes(FIGHT_OPENING), "not inside it");
  assert.ok(held.content.includes("=== GAME STATE (authoritative"), "and the standing state");
  assert.ok(!held.content.includes(THIS_MOMENT_HEADING), "but not the moment");
  assert.ok(!/HP \d+\/300/.test(held.content), "nor what the sheets have moving");
  assert.ok(!held.content.includes("Date and time:"), "nor the clock");
  for (const moving of ["Current scene:", "Current location:", "Tracked NPCs", "Established facts", "Quests:"]) {
    assert.ok(!held.content.includes(moving), `nor ${moving} (it changes in exploration, V21 R2)`);
  }
  const moment = momentOf(first);
  assert.ok(moment, "the moment rides after the history");
  assert.ok(first.messages.indexOf(moment) > 2, "after the history, not in the standing state's place");
  assert.ok(/Party, as they stand now:[\s\S]*HP \d+\/300/.test(moment.content), "the hit points are in the moment");
  assert.ok(moment.content.includes("Date and time:"), "with the clock");
  assert.ok(!moment.content.includes(FIGHT_OPENING), "the fight's rules ride once");
  standing = held.content;
});

await test("a hit taken changes the moment, not the standing state", async () => {
  const bram = listSheets(campaign.id)[0];
  patchSheet(bram.id, { currentHp: 211 });
  const next = await playerTurn("I shove the bandit into the ditch.");
  assert.equal(standingOf(next).content, standing, "the standing state is word for word the same");
  assert.ok(fightOf(next).content.startsWith("=== THIS FIGHT ==="), "the fight's rules hold their place");
  assert.ok(momentOf(next).content.includes("211"), "the new HP is in the moment");
});

const FACT = "The miller hid the silver key under the wheel.";

await test("a new fact goes with the moment, and the standing state holds", async () => {
  insertFact({ campaignId: campaign.id, category: "world", subject: "The silver key", fact: FACT, source: "manual" });
  const next = await playerTurn("I press the attack.");
  assert.equal(standingOf(next).content, standing, "the standing state is word for word the same");
  assert.ok(momentOf(next).content.includes(FACT), "the fact is in the moment");
});

await test("off, the facts stand ahead of the history", async () => {
  delete process.env.DM_STEADY_STATE;
  const next = await playerTurn("I hold my ground.");
  assert.ok(standingOf(next).content.includes(FACT), "in the standing state");
  assert.ok(!momentOf(next).content.includes(FACT), "not in the moment");
  process.env.DM_STEADY_STATE = "1";
});

server.close();
// Under Vitest the setup file owns the scratch directory, and Windows
// holds the open database, so a failed removal is left to it.
try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch {}
console.log(`winks steady state: ${passed} tests passed`);
