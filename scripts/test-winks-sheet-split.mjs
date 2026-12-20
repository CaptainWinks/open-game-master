// The party's sheets in two parts (winks fork, DM_SHEET_SPLIT=1 with
// DM_STEADY_STATE=1, src/lib/dm/sheet-split.ts): what holds all fight
// (abilities, features, gear names, the story) stands ahead of the history
// and stays word for word the same, and what moves (HP, conditions, slots,
// item counts) opens the moment by characterId. Whole in the moment, each
// sheet was written to the prompt cache again (about 3K tokens) every turn.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odm-sheet-split-"));
process.env.SQLITE_DB_PATH = path.join(dir, "test.sqlite");
process.env.DB_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.OPENAI_COMPAT_CONTEXT = "131072";
process.env.DM_THINKING = "0";
process.env.DM_TURN_WARMUP = "0";
process.env.DM_MOMENT_AFTER_HISTORY = "1";
// On as it is on our table: the steady state overrides it.
process.env.DM_STATE_AFTER_HISTORY = "1";
process.env.DM_STEADY_STATE = "1";
process.env.DM_SHEET_SPLIT = "1";
register("./lib/register-alias.mjs", import.meta.url);

const { THIS_MOMENT_HEADING } = await import("../src/lib/prompt-boundary.ts");
const { SHEETS_NOW_HEADING, SHEETS_STEADY_HEADING, splitSheetText } = await import("../src/lib/dm/sheet-split.ts");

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
  const made = createCampaign(lead.id, { title: "Split", description: "A road.", theme: "a road", maxPlayers: 2, startingLevel: 1, difficulty: "normal", gameSettings: { ttsEnabled: false } });
  updateStorySettings(made.id, { textProvider: "custom", customBaseUrl: baseUrl, customModel: "fake", imageGenerationEnabled: false, autoImages: false });
  setCampaignStatus(made.id, "active");
  const sheet = createSheet(made.id, lead.id, 1, createSheetSchema.parse({
    name: "Bram", race: "human", class: "fighter", abilities: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 }, maxHp: 300, ac: 16,
    hitDice: { die: "d10", total: 1, spent: 0 },
    proficiencies: { saves: ["str", "con"], skills: ["athletics"], languages: ["common"], tools: [], armor: [], weapons: [] },
    backstory: "Raised by river smugglers on the Vell.",
    equipment: [{ name: "Longsword" }, { name: "Arrows", qty: 20 }],
  }));
  patchSheet(sheet.id, { maxHp: 300, currentHp: 300 });
  insertCampaignMessage({ campaignId: made.id, seq: allocateSeq(made.id), authorType: "player", userId: lead.id, characterId: sheet.id, content: "Bandits leap from the ditch! I draw my sword." });
  return getCampaignById(made.id);
})();

const isMoment = (message) => message.role === "user" && typeof message.content === "string" && message.content.includes(THIS_MOMENT_HEADING);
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
await test("the steady part of the sheet stands before the history, what moves opens the moment", async () => {
  const first = await playerTurn("I swing my longsword at the nearest bandit.");
  const held = standingOf(first).content;
  assert.ok(held.includes(SHEETS_STEADY_HEADING), "the sheets' steady part is in the standing state");
  assert.ok(held.includes("Raised by river smugglers"), "with the backstory");
  assert.ok(held.includes("STR 16"), "the ability scores");
  assert.ok(held.includes("Skill proficiencies: Athletics"), "the skills");
  assert.ok(held.includes("Arrows") && !held.includes("Arrows x20"), "the gear by name, not its count");
  assert.ok(!/\n {2}HP \d+\/\d+/.test(held), "but not the HP");
  assert.ok(!held.includes("Party:\n"), "and not the whole sheets");
  const moment = momentOf(first).content;
  assert.ok(first.messages.indexOf(momentOf(first)) > 2, "the moment rides after the history");
  assert.ok(moment.includes(SHEETS_NOW_HEADING), "the moving part opens the moment");
  assert.ok(/\n {2}HP \d+\/\d+/.test(moment), "with the HP");
  assert.ok(moment.includes("Arrows x20"), "the counts");
  const bram = listSheets(campaign.id)[0];
  assert.ok(moment.includes(`- Bram characterId=${bram.id}:`), "under the sheet's characterId");
  assert.ok(!moment.includes("Raised by river smugglers"), "and not the backstory again");
  standing = held;
});

await test("a hit, a condition and an arrow spent change the moment, not the standing state", async () => {
  const bram = listSheets(campaign.id)[0];
  patchSheet(bram.id, { currentHp: 211, conditions: ["poisoned"], equipment: [{ name: "Longsword", qty: 1 }, { name: "Arrows", qty: 17 }] });
  const next = await playerTurn("I shove the bandit into the ditch.");
  assert.equal(standingOf(next).content, standing, "the standing state is word for word the same");
  const moment = momentOf(next).content;
  assert.ok(moment.includes("HP 211/"), "the new HP is in the moment");
  assert.ok(moment.includes("Arrows x17"), "the new count");
  assert.ok(moment.includes("poisoned"), "the condition");
});

await test("a caster's slots and concentration move, the spell list stands", async () => {
  const text = [
    "- Ilse (Medium human wizard 3) characterId=s1 played by ann",
    "  HP 14/18 | AC 12 | Speed 30 | Passive Perception 11 | Initiative +2 | Hit Dice 3/3 d6",
    "  STR 8(-1) DEX 14(+2) CON 12(+1) INT 16(+3) WIS 12(+1) CHA 10(+0) | Save proficiencies: INT, WIS",
    "  Conditions: blessed",
    "    Bless: +1d4 to attacks and saves.",
    "  Spell slots: L1 2/4 L2 1/2 | Save DC 13 | Spells (complete list, they can cast nothing else): Shield, Web | Concentrating on: Web",
    "  Backstory: A scribe.",
  ].join("\n");
  const split = splitSheetText({ id: "s1", name: "Ilse", equipment: [], concentratingOn: "Web" }, text);
  assert.deepEqual(split.steady, [
    "- Ilse (Medium human wizard 3) characterId=s1 played by ann",
    "  STR 8(-1) DEX 14(+2) CON 12(+1) INT 16(+3) WIS 12(+1) CHA 10(+0) | Save proficiencies: INT, WIS",
    "  Save DC 13 | Spells (complete list, they can cast nothing else): Shield, Web",
    "  Backstory: A scribe.",
  ]);
  assert.deepEqual(split.now, [
    "- Ilse characterId=s1:",
    "  HP 14/18 | AC 12 | Speed 30 | Passive Perception 11 | Initiative +2 | Hit Dice 3/3 d6",
    "  Conditions: blessed",
    "    Bless: +1d4 to attacks and saves.",
    "  Spell slots: L1 2/4 L2 1/2 | Concentrating on: Web",
  ]);
});

await test("a multiclass caster's lists stand, the shared slots move", async () => {
  const text = [
    "- Rook (Medium elf cleric 2 / wizard 1 (level 3)) characterId=s2 played by bo",
    "  Spell slots (SHARED across their caster classes): L1 3/4",
    "    As a cleric (WIS, Save DC 12): Bless, Cure Wounds",
    "    As a wizard (INT, Save DC 11): Shield",
    "    They can cast nothing beyond those lists. Concentrating on: Bless",
    "  Some new upstream line: 3 of something",
  ].join("\n");
  const split = splitSheetText({ id: "s2", name: "Rook", equipment: [], concentratingOn: "Bless" }, text);
  assert.deepEqual(split.steady.slice(1), ["    As a cleric (WIS, Save DC 12): Bless, Cure Wounds", "    As a wizard (INT, Save DC 11): Shield"]);
  assert.deepEqual(split.now.slice(1), [
    "  Spell slots (SHARED across their caster classes): L1 3/4",
    "    They can cast nothing beyond those lists. Concentrating on: Bless",
    "  Some new upstream line: 3 of something",
  ]);
});

await test("off, the whole sheets open the moment again", async () => {
  delete process.env.DM_SHEET_SPLIT;
  const next = await playerTurn("I hold my ground.");
  assert.ok(!standingOf(next).content.includes(SHEETS_STEADY_HEADING), "no steady part in the standing state");
  assert.ok(momentOf(next).content.includes("Party:\n") && momentOf(next).content.includes("Raised by river smugglers"), "the whole sheets are in the moment");
  process.env.DM_SHEET_SPLIT = "1";
});

server.close();
// Under Vitest the setup file owns the scratch directory, and Windows
// holds the open database, so a failed removal is left to it.
try {
  fs.rmSync(dir, { recursive: true, force: true });
} catch {}
console.log(`winks sheet split: ${passed} tests passed`);
