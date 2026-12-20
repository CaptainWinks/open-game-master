// Staging copied from scripts/test-enforce-turn-advance.mjs (winks fork), for the one case below.
// Every fight keeps advancing, whatever happens to the combatants, and
// whenever an order is ready the turn rests on a player character whose
// player holds the floor. Every die that matters is forced.
//
// The rules, from the engine's own contract (src/lib/dm/encounter-tools.ts):
//   - With nobody able to act (down, incapacitated, surprised) the turn still
//     goes round: End Turn, the lead's skip and the model's end_turn move it,
//     and after each DM turn the server ends a turn its owner cannot take, so
//     the enemies keep acting, timed conditions run out, save-ends ones are
//     saved against, and the downed roll death saves, until somebody can act
//     again or nothing more can change.
//   - The order locks when the last initiative lands, even with nobody able
//     to act; a fight with nobody alive to field never starts.
//   - A combatant who leaves the order holding the turn (a companion
//     dismissed, a summon dropped or turned hostile, a PC the DM took out)
//     takes no turn with them: it passes on as End Turn would, and whoever
//     acted before them does not get theirs back.
//   - An edit around the one acting keeps their turn and what it spent.
//   - The enemies a pass outside the model's own end_turn walks past are
//     due, at every table: the floor waits for them, End Turn included, and
//     the pass's note names them; the next DM turn reads them in GAME STATE
//     too, in place of waiting on the player up next, may play them, and
//     its end plays the ones it leaves.
//   - A turn is named by whose it is, so an entry spliced in above the one
//     acting does not re-arm what happens once a turn.
//   - The model's own pass is said once, after its narration, and every
//     wake the server asks for leaves a note for the woken turn to answer.
//   - The party falls once: all of it dead with nobody left to raise them
//     ends the fight as lost; all down with somebody only stable is told
//     once, and the rounds stop waking the DM.
//   - Pointer, floor and the engine's turn gate always name the same
//     combatant, and the Hand and the board say whose turn it is: that
//     combatant's, or, while the enemies the pointer walked past are still
//     due, the enemy's (src/lib/dm/turn-owner.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openWorld } from "./lib/enforce-world.mjs";
import { suite } from "./lib/enforce-harness.mjs";
import { combatKit, DUMMY } from "./lib/enforce-combat.mjs";
import { call, fakeModel, reply } from "./lib/enforce-narrator.mjs";

const { sideOf } = await import("../src/lib/dm/combatant.ts");
const { getDatabase } = await import("../src/lib/db/core.ts");
const { allocateSeq, getFloor, setFloor, setDmMode } = await import("../src/lib/db/campaigns.ts");
const { insertCampaignMessage, listRecentMessages } = await import("../src/lib/db/messages.ts");
const { createCompanionUser } = await import("../src/lib/db/users.ts");
const { createSheet, markSheetAsCompanion } = await import("../src/lib/db/sheets.ts");
const { createDmTurn, getDmTurn, saveDmTurn } = await import("../src/lib/db/dm-turns.ts");
const { createEncounter, insertEnemy, patchEnemyConditions, turnKey } = await import("../src/lib/db/encounters.ts");
const { setTokenHidden } = await import("../src/lib/db/battle-maps.ts");
const { activePublicEncounter } = await import("../src/lib/db/encounter-view.ts");
const { listRecentRolls } = await import("../src/lib/db/rolls.ts");
const tools = await import("../src/lib/dm/encounter-tools.ts");
const { actingCombatantId } = await import("../src/lib/dm/can-act.ts");
const { freshBudget } = await import("../src/lib/dm/action-budget.ts");
const { editInitiative, newNpcEntryId, resetInitiative } = await import("../src/lib/dm/initiative.ts");
const { enemyTurnRefusal } = await import("../src/lib/dm/enemy-turn-order.ts");
const { handOnFromBanner, invokeEngine } = await import("../src/lib/dm/invoke.ts");
const { spawnSummons, endSpellSummons } = await import("../src/lib/dm/summon-store.ts");
const { freshLastHit } = await import("../src/lib/dm/last-hit.ts");
const { registerDmWaker } = await import("../src/lib/dm/wake.ts");
const { turnFromEncounter } = await import("../src/lib/battlemap/hand-table.ts");
const { buildPlayerMapView } = await import("../src/lib/battlemap/view.ts");
const { ENEMY_TURN_NAME } = await import("../src/lib/dm/turn-owner.ts");
const { findSummonForm } = await import("../src/lib/srd/summon-forms.ts");
const { summonSchema } = await import("../src/lib/schemas/summon.ts");
const { composerGate } = await import("../src/app/campaigns/[campaignId]/composerGate.ts");
const { translate } = await import("../src/lib/messages-logic.ts");
// The gate's placeholder sentences come from the dictionaries; this suite
// reads the English ones.
const en = (key, vars) => translate("en", key, vars);
const { ENEMY_TURNS_CUE } = await import("../src/lib/dm/enemies-due.ts");
const { handleDismissCompanion } = await import("../src/lib/dm/companion-tools.ts");
const { startDmTurn } = await import("../src/lib/dm/turn.ts");
// Loaded before the waker below, which takes its place in the registry.
const { requestDmTurn } = await import("../src/lib/dm/loop.ts");

const { test, finish } = suite("test-enforce-turn-advance");

// The DM wakes the server asks for, per campaign.
const wakes = [];
registerDmWaker((campaignId) => wakes.push(campaignId));
const wokenFor = (world) => wakes.filter((id) => id === world.campaignId).length;

// ---- staging ----

// A table of `names.length` heroes and `goblins` dummies. Heroes roll from
// 19 down in the order named, the dummies 1 unless `goblinFace` says where
// they stand: with 12, a goblin sits after the first hero.
async function table(names, { goblins = 1, goblinFace = 1, world: options = {} } = {}) {
  const world = await openWorld({ campaign: { maxPlayers: 8 }, ...options });
  const kit = await combatKit(world);
  const heroes = names.map((name) => world.addHero({ name, abilities: { dex: 10, con: 10, wis: 10 } }));
  const heroFaces = Object.fromEntries(heroes.map((hero, index) => [hero.id, 19 - index * 8]));
  await kit.fight(goblins, { heroFaces, enemyFace: goblinFace });
  return { world, kit, heroes, campaign: () => world.campaign() };
}

const userOf = (world, sheetId) => world.sheet(sheetId).userId;
const current = (world) => {
  const encounter = world.encounter();
  return encounter?.orderReady ? encounter.order[encounter.turnIndex] : null;
};
const currentName = (world) => current(world)?.name ?? null;

// The DM turn that just finished, as finalize() runs it: its narration is
// posted, then the turn order is settled. A DM turn the server wakes runs
// only when something was posted after the last narration (startDmTurn), so
// every wake must leave a note behind it.
function dmTurnEnds(world, turn = createDmTurn(world.campaignId, [], "ai")) {
  insertCampaignMessage({ campaignId: world.campaignId, seq: allocateSeq(world.campaignId), authorType: "dm", content: "The fight goes on." });
  const woken = wokenFor(world);
  tools.advanceAfterTurn(world.campaign(), turn);
  if (wokenFor(world) > woken) {
    const [last] = listRecentMessages(world.campaignId, 1);
    assert.notEqual(last.authorType, "dm", "a wake with nothing posted since the narration would be a DM turn that never runs");
  }
  return turn;
}

// The model's end_turn, through the console façade with an AI actor.
async function aiEndTurn(world, characterId, turn = createDmTurn(world.campaignId, [], "ai")) {
  return invokeEngine(world.campaign(), { kind: "ai", turnId: turn.id }, { name: "end_turn", args: { characterId } });
}

function stun(world, sheetId, condition) {
  if (condition === "0 hp") {
    world.patch(sheetId, { currentHp: 0, deathSaves: { successes: 0, failures: 0, stable: false, dead: false } });
  } else {
    world.patch(sheetId, { conditions: [condition] });
  }
}

const deathSavesOf = (world, sheetId) =>
  listRecentRolls(world.campaignId, 200).filter((roll) => roll.characterId === sheetId && /death save/.test(roll.detail ?? ""));
const enemyRollsOf = (world, enemyId) =>
  listRecentRolls(world.campaignId, 200).filter((roll) => roll.attacker?.kind === "enemy" && roll.attacker.id === enemyId);

function killEnemy(enemyId) {
  getDatabase().prepare(`UPDATE encounter_enemies SET status = 'dead', current_hp = 0 WHERE id = ?`).run(enemyId);
}

// Pointer, floor, the engine's gate, the Hand and the board name the same
// player character, and only that character's player may end the turn.
// While the enemies the pointer walked past are still due, the pointer and
// the floor already name the player up next, but the turn is the enemies':
// the projection names the enemy side and that player as up next, no Hand
// is on its turn, and the board names the enemy and lights no figure
// (src/lib/dm/turn-owner.ts, table audit 2026-10-26 T11).
function agree(world, kit, label) {
  const encounter = world.encounter();
  if (!encounter?.orderReady) {
    return;
  }
  const entry = encounter.order[encounter.turnIndex];
  assert.equal(entry?.kind, "pc", `${label}: the pointer rests on a player character, not ${entry?.kind} ${entry?.name}`);
  const floor = getFloor(world.campaignId);
  const fight = floor.mode === "hold" ? floor.next : floor;
  assert.equal(fight.mode, "initiative", `${label}: the fight holds the floor`);
  assert.deepEqual(fight.userIds, [entry.userId], `${label}: the floor names ${entry.name}'s player`);
  assert.equal(actingCombatantId(encounter), entry.characterId, `${label}: the engine's turn gate`);
  const enemiesFirst = (encounter.legendary.due ?? []).length > 0;
  const named = { id: entry.characterId, name: entry.name };
  const shown = activePublicEncounter(world.campaignId);
  assert.deepEqual(shown.acting, enemiesFirst ? { id: "", name: ENEMY_TURN_NAME } : named, `${label}: whose turn the table is told`);
  assert.deepEqual(shown.upNext, enemiesFirst ? named : undefined, `${label}: who is up next`);
  for (const sheet of world.sheets()) {
    const hand = turnFromEncounter(shown, sheet, { myTurn: false, currentName: "" });
    assert.equal(hand.myTurn, !enemiesFirst && sheet.id === entry.characterId, `${label}: ${sheet.name}'s Hand`);
  }
  if (kit.map()) {
    const board = buildPlayerMapView(world.campaignId, world.owner.id, { fullVision: true });
    // A hero who joined mid-fight has no token yet, and the board marks none.
    const lit = enemiesFirst ? null : (kit.token(entry.characterId)?.id ?? null);
    assert.equal(board?.turn?.tokenId ?? null, lit, `${label}: the board's turn token`);
    assert.equal(board?.currentTurnName, enemiesFirst ? ENEMY_TURN_NAME : entry.name, `${label}: the board's turn name`);
  }
  for (const other of new Set(encounter.order.filter((one) => one.kind === "pc").map((one) => one.userId))) {
    if (other !== entry.userId) {
      assert.equal(tools.endOwnTurn(world.campaignId, other), false, `${label}: End Turn refused to another player`);
    }
  }
}

// A summoned wolf of Kara's, placed in the order as `initiative` says.
function summonWolf(world, caster, { initiative = "caster", rounds = 10, hostileOnBreak = false, spell = "Conjure Animals", wrapClock = false } = {}) {
  const form = findSummonForm("wolf");
  const record = summonSchema.parse({
    spell,
    casterId: caster.id,
    casterName: caster.name,
    form: form.name,
    concentration: true,
    ...(hostileOnBreak ? { hostileOnBreak: true } : {}),
  });
  const [wolf] = spawnSummons(world.campaign(), world.sheet(caster.id), { form, count: 1, record, rounds, slotLevel: 3, initiative });
  // A spell's clock counts on its caster's turns (src/lib/dm/condition-tick.ts).
  // These tests are about the pointer when a creature fades just as its turn
  // is reached, which a clock with no caster in the order does at the wrap.
  if (wrapClock) {
    const { summoned } = world.sheet(wolf.id).conditionMeta;
    const unanchored = { ...summoned };
    delete unanchored.source;
    world.patch(wolf.id, { conditionMeta: { ...world.sheet(wolf.id).conditionMeta, summoned: unanchored } });
  }
  return wolf;
}

// An AI companion, with the bot user behind it, rolled into the order.
function companion(world, name, initiative, template) {
  const bot = createCompanionUser(name);
  const sheet = createSheet(world.campaignId, bot.id, 1, { ...world.sheet(template.id), name });
  markSheetAsCompanion(sheet.id, "party", "cheerful");
  tools.recordInitiativeRoll(world.campaignId, sheet.id, initiative);
  return world.sheet(sheet.id);
}

const orderNames = (world) => world.encounter().order.map((entry) => entry.name);
const due = (world) => world.encounter().legendary.due ?? [];
const handoff = (world) => world.encounter().legendary.handoff ?? null;

// ---- nobody able to act never freezes a fight ----
// (Some tests below hold on upstream too: they guard behaviour this change
// reroutes, a companion's turn or a newcomer who can act.)

// ---- the DM turn a pass wakes is told which enemies are due ----

const model = await fakeModel();
// Everything the model was given: a chat model reads GAME STATE's turn-to-turn
// part (the fight, and so the enemies due) after the history, as its own user
// message (src/lib/dm/prompt.ts momentAfterHistory).
const gameState = (request) => request.messages.map((message) => message.content ?? "").join("\n\n");
const WAITING = (name) =>
  `Waiting on ${name}'s player: they have not declared an action this turn. Set the scene and ask what ${name} does; the server refuses any action or end_turn for ${name} until they do.`;
// `closing`: the enemies are the last of the round before `round`, and the
// hero opens `round` (issue 931: "act before" had them go first in it).
const DUE = (enemies, name, round, closing = false) => {
  const one = enemies.length === 1;
  const listed = enemies.map((enemy) => `${enemy.displayName} [enemyId=${enemy.id}]`).join(" and ");
  return closing
    ? `${listed} ${one ? "takes its turn" : "take their turns"} now, the last of round ${round - 1}; the turn passed ${one ? "it" : "them"} outside your turn. ${ENEMY_TURNS_CUE} Then round ${round} begins with ${name}: a new turn, its action, bonus action and movement unspent.`
    : `${listed} ${one ? "acts" : "act"} before ${name}; the turn passed ${one ? "it" : "them"} outside your turn. ${ENEMY_TURNS_CUE} ${name}'s turn comes after ${one ? "its" : "theirs"}: a new turn in round ${round}, its action, bonus action and movement unspent.`;
};
const lastTurnNote = (world) => listRecentMessages(world.campaignId, 200).filter((message) => message.glyph === "cue-battle").at(-1)?.content;
const backstopNotes = (world) => listRecentMessages(world.campaignId, 200).filter((message) => message.content.startsWith("Skipped enemy turns"));

// One whole DM turn, as the server's wake runs it on what was posted since
// the last narration; returns the GAME STATE the model was given.
async function wokenTurn(world, replies = []) {
  model.script(replies);
  await startDmTurn(world.campaignId);
  assert.ok(model.requests.length, "the DM turn ran");
  return gameState(model.requests[0]);
}

// Something posted since the narration that is no word from a player, so the
// turn that answers it still waits on theirs.
const tableNote = (world, content) => world.say("system", content);

async function soloWrap() {
  const staged = await table(["Kara"], { goblins: 2, world: { campaign: { maxPlayers: 8, difficulty: "deadly" } } });
  const { world, kit, heroes: [kara] } = staged;
  model.pointAt(world);
  world.patch(kara.id, { maxHp: 200, currentHp: 200 });
  kit.place(kara.id, 5, 5);
  world.enemies().forEach((goblin, index) => kit.place(goblin.id, 4 + index * 2, 6));
  assert.equal(kit.endTurn(userOf(world, kara.id)), true);
  // The goblins close round 1; Kara's next turn is round 2's (issue 713).
  assert.equal(world.encounter().round, 1, "End Turn walked to the end of the order, the round turning over once the goblins have gone");
  assert.deepEqual(due(world), world.enemies().map((goblin) => goblin.id));
  return staged;
}


// ---- winks fork: goblins played, then the GM's companion ends its turn and wraps the round in the same reply ----
// Before the fix (src/lib/dm/encounter-tools.ts finishPassBeforeMove) the goblins stayed due and the backstop
// played them again with round 2's actions: each attacked twice in a row (live 2026-11-29, Brakk took 9 extra).
for (const how of ["pc_attack endTurn", "end_turn"]) {
  await test(`The goblins the model plays before a companion the GM plays (${how}): goblins the model plays before a companion swing once when the companion's turn ends the round`, async () => {
    const staged = await table(["Kara"], { goblins: 2, goblinFace: 12, world: { campaign: { maxPlayers: 8, difficulty: "deadly" } } });
    const { world, kit, heroes: [kara] } = staged;
    const pip = companion(world, "Pip", 4, kara);
    model.pointAt(world);
    world.patch(kara.id, { maxHp: 200, currentHp: 200 });
    world.patch(pip.id, { maxHp: 200, currentHp: 200 });
    kit.place(kara.id, 5, 5);
    world.enemies().forEach((goblin, index) => kit.place(goblin.id, 4 + index * 2, 6));
    const goblins = world.enemies();
    assert.equal(kit.endTurn(userOf(world, kara.id)), true);
    console.log(`  order: ${orderNames(world).join(", ")}; due ${due(world).length}; round ${world.encounter().round}; up ${currentName(world)}`);
    const swings = goblins.map((goblin) => call("enemy_attack", { enemyId: goblin.id, targetCharacterId: kara.id }));
    const pipEnds = how === "end_turn"
      ? [call("end_turn", { characterId: pip.id })]
      : [call("pc_attack", { characterId: pip.id, attacks: [{ targetEnemyId: goblins[0].id, weapon: "Unarmed Strike" }], endTurn: true })];
    world.dice(new Array(40).fill(2));
    await wokenTurn(world, [reply({ calls: swings }), reply({ calls: pipEnds }), reply({ text: "The goblins lunge; Pip swings and misses." })]);
    world.clearDice();
    const counts = goblins.map((goblin) => enemyRollsOf(world, goblin.id).filter((roll) => roll.kind === "attack").length);
    console.log(`  after: round ${world.encounter().round}; up ${currentName(world)}; goblin attack rolls ${counts.join(",")}; backstop notes ${backstopNotes(world).length}: ${backstopNotes(world).map((m) => m.content.slice(0, 160)).join(" | ")}`);
    for (const [index, goblin] of goblins.entries()) {
      assert.equal(counts[index], 1, `${goblin.displayName} swung once in round 1`);
    }
    assert.equal(backstopNotes(world).length, 0, "the backstop played nobody");
    agree(world, kit, "after the turn");
    assert.equal(currentName(world), "Kara");
  });
}

model.close();

finish();
