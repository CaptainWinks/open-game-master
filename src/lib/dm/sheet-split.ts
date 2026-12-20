// The party's sheets in two parts (winks fork, DM_SHEET_SPLIT=1 with
// DM_STEADY_STATE=1, buildGameStateBlock). With the steady state the whole
// sheets open the moment after the history, so a fight turn wrote every
// sheet to the prompt cache again (about 3K tokens each) though only its HP,
// conditions and slots moved. Split, what holds all fight (abilities,
// skills, features, spells known, gear, the story) stands ahead of the
// history and stays cached; what moves rides in the moment under the
// sheet's characterId.
//
// The split works on describeSheet's finished lines, so upstream's sheet
// text merges untouched. Only lines known to hold still go ahead; any other
// line, a new one upstream adds included, stays in the moment. A line
// wrongly left in the moment costs a little cache, never a stale number:
// the whole prompt is built again every turn.
import type { CharacterSheet } from "@/lib/schemas/sheet";
import { describeEquipmentItem } from "@/lib/dm/equipment-line";

export const SHEETS_STEADY_HEADING =
  "Party (each character's sheet; what changes turn to turn, their HP, AC, speed, conditions, slots, resources, concentration, item counts and purse, is under \"Party now\" in the moment, by characterId, and that is authoritative):";
export const SHEETS_NOW_HEADING = "Party now (the current state of each sheet in Party, by characterId; authoritative):";

export function sheetSplit(): boolean {
  return process.env.DM_SHEET_SPLIT === "1";
}

// Line starts that hold still from turn to turn. The header ("- Name ...")
// and the ability scores are matched apart.
const STEADY_STARTS = [
  "  Skill proficiencies:",
  "  Languages ",
  "  Features & traits ",
  "  Class primer:",
  "  Their traits read ",
  "  Ritual options ",
  "  Background:",
  "  Gender:",
  "  Drawn to:",
  "  Open to ",
  "  Appearance:",
  "  Backstory:",
  "  Personality:",
  "  Their player hopes ",
  // A multiclass caster's own DC and spell list; the shared slots and the
  // concentration are lines of their own.
  "    As a ",
];
const ABILITIES = /^ {2}STR \d/;
const EQUIPMENT = "  Equipment (complete inventory, they carry nothing else): ";
const PURSE = " | Purse: ";
const SLOTS = "  Spell slots: ";
const SAVE_DC = " | Save DC ";

type SplitSheet = { steady: string[]; now: string[] };

export function splitSheetText(sheet: Pick<CharacterSheet, "id" | "name" | "equipment" | "concentratingOn">, text: string): SplitSheet {
  const steady: string[] = [];
  const now: string[] = [];
  // A deeper line ("    ...") goes where its parent went.
  let parentSteady = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("- ") || ABILITIES.test(line)) {
      steady.push(line);
      parentSteady = true;
      continue;
    }
    if (line.startsWith(EQUIPMENT)) {
      const purseAt = line.lastIndexOf(PURSE);
      const purse = purseAt >= 0 ? line.slice(purseAt + PURSE.length) : "";
      const items = sheet.equipment ?? [];
      // Counts move (arrows, potions); the names hold until an item comes or goes.
      const names = items.length
        ? items.map((item) => describeEquipmentItem({ ...item, qty: 1 }, items)).join(", ")
        : "none";
      const counted = items.filter((item) => item.qty > 1).map((item) => `${item.name} x${item.qty}`);
      steady.push(`${EQUIPMENT}${names} (how many of each, and the purse: Party now)`);
      now.push(`  Item counts: ${counted.length ? counted.join(", ") : "one of each"}${purse ? `${PURSE}${purse}` : ""}`);
      parentSteady = false;
      continue;
    }
    const dcAt = line.startsWith(SLOTS) ? line.indexOf(SAVE_DC) : -1;
    if (dcAt >= 0) {
      const held = sheet.concentratingOn ? ` | Concentrating on: ${sheet.concentratingOn}` : "";
      let rest = line.slice(dcAt + 3);
      if (held && rest.endsWith(held)) {
        rest = rest.slice(0, -held.length);
      }
      steady.push(`  ${rest}`);
      now.push(`${line.slice(0, dcAt)}${held}`);
      parentSteady = false;
      continue;
    }
    if (STEADY_STARTS.some((start) => line.startsWith(start))) {
      steady.push(line);
      parentSteady = !line.startsWith("    ");
      continue;
    }
    if (line.startsWith("    ") && parentSteady) {
      steady.push(line);
      continue;
    }
    now.push(line);
    if (!line.startsWith("    ")) {
      parentSteady = false;
    }
  }
  return { steady, now: [`- ${sheet.name} characterId=${sheet.id}:`, ...now] };
}

export function splitPartyBlocks(parts: SplitSheet[]): { steady: string; now: string } {
  return {
    steady: `${SHEETS_STEADY_HEADING}\n${parts.map((part) => part.steady.join("\n")).join("\n")}`,
    now: `${SHEETS_NOW_HEADING}\n${parts.map((part) => part.now.join("\n")).join("\n")}`,
  };
}
