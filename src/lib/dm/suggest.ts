// "Suggest my move" (winks fork): asks the utility model for a few good options
// for the character whose fight turn it is, from that character's sheet and
// the fight as the player's own screen shows it; out of a fight, for the
// player's selected character in the current scene. Read-only: nothing is
// stored, no turn is spent, and the storyteller's prompt is untouched.
import { getCampaignById } from "@/lib/db/campaigns";
import { getActiveEncounter } from "@/lib/db/encounters";
import { activePublicEncounter } from "@/lib/db/encounter-view";
import { listRecentMessages } from "@/lib/db/messages";
import { getSheetForUser, listSheets } from "@/lib/db/sheets";
import { effectiveMaxHp } from "@/lib/dm/condition-logic";
import { describeSheet } from "@/lib/dm/prompt";
import { requestUtilityMessage } from "@/lib/dm/model";
import { trackUtilityCall } from "@/lib/dm/call-tracker";
import { withLanguage } from "@/lib/dm/table-language-logic";
import { arcTextTimeoutMs, type ChatMessage } from "@/lib/model-client";
import { initiativeCharacter } from "@/lib/player-characters";
import { ownTurnOf } from "@/lib/dm/held-turn";
import { withoutRollMarkers } from "@/lib/dm/tool-text";
import {
  SUGGEST_EXPLORE_SYSTEM,
  SUGGEST_SYSTEM,
  describeFightForPlayer,
  describeSceneForPlayer,
  parseSuggestions,
  type MoveSuggestion,
} from "@/lib/dm/suggest-logic";

const RECENT_MESSAGES = 8;
const RECENT_CHARS = 700;
// Out of a fight the story is the whole picture, so the coach reads more of it.
const EXPLORE_MESSAGES = 12;
const EXPLORE_CHARS = 900;

export type SuggestResult = { characterName: string; options: MoveSuggestion[] } | { error: string; status: number };

export async function suggestMoves(campaignId: string, userId: string): Promise<SuggestResult> {
  const campaign = getCampaignById(campaignId);
  if (!campaign) return { error: "Campaign not found.", status: 404 };
  const encounter = getActiveEncounter(campaignId);
  const view = activePublicEncounter(campaignId);
  if (!encounter) return suggestOutsideFight(campaign, userId);
  if (!view?.orderReady) return { error: "The fight is still being set up.", status: 409 };
  const sheets = listSheets(campaignId);
  // The character whose turn it is, if this player acts for it: their own
  // hero or a companion they command (the same rule the Hand follows).
  const acting = sheets.find((sheet) => ownTurnOf(encounter, sheet.id) && initiativeCharacter(sheets, userId, sheet.id)) ?? null;
  if (!acting) return { error: "It is not your turn.", status: 409 };

  const fight = describeFightForPlayer({
    round: view.round,
    actingName: acting.name,
    order: view.order.map((entry) => ({ name: entry.name, kind: entry.kind, hidden: entry.hidden })),
    enemies: view.enemies.map((enemy) => ({
      name: enemy.name,
      health: enemy.health,
      status: enemy.status,
      hidden: enemy.hidden,
      conditions: enemy.conditions,
      knockedOut: enemy.knockedOut,
    })),
    party: sheets
      .filter((sheet) => !sheet.summon)
      .map((sheet) => ({ name: sheet.name, currentHp: sheet.currentHp, maxHp: effectiveMaxHp(sheet), conditions: sheet.conditions })),
    turn: view.turn ?? null,
  });
  const recent = recentLines(campaignId, RECENT_MESSAGES, RECENT_CHARS);

  const messages: ChatMessage[] = [
    { role: "system", content: withLanguage(SUGGEST_SYSTEM, campaign.gameSettings.tableLanguage) },
    {
      role: "user",
      content: [
        "READ-ONLY DATA START",
        `[sheet] The character whose turn it is:\n${describeSheet(acting, "the player", false, {
          encumbrance: campaign.gameSettings.variantRules.encumbrance,
        })}`,
        `[fight]\n${fight}`,
        recent.length ? `[recent] The last moments at the table:\n${recent.join("\n")}` : "",
        "READ-ONLY DATA END",
        "",
        `Suggest ${acting.name}'s best moves this turn.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  return askCoach(campaign, acting.name, messages, "fight");
}

type CampaignRecord = NonNullable<ReturnType<typeof getCampaignById>>;

function recentLines(campaignId: string, count: number, chars: number): string[] {
  return listRecentMessages(campaignId, count)
    .map((message) => {
      const text = withoutRollMarkers(message.content).replace(/\s+/g, " ").trim();
      const clipped = text.length > chars ? `…${text.slice(-chars)}` : text;
      return `${message.authorType === "dm" ? "GM" : message.authorType === "player" ? "Player" : "Table"}: ${clipped}`;
    })
    .filter((line) => line.length > 8);
}

// Out of a fight: options for the character this player has selected.
async function suggestOutsideFight(campaign: CampaignRecord, userId: string): Promise<SuggestResult> {
  const acting = getSheetForUser(campaign.id, userId);
  if (!acting) return { error: "Make a character first.", status: 409 };
  const sheets = listSheets(campaign.id);
  const scene = describeSceneForPlayer({
    actingName: acting.name,
    scene: campaign.scene,
    openThreads: campaign.questLog,
    party: sheets
      .filter((sheet) => !sheet.summon && !(sheet.isCompanion && sheet.companionKind === "guest"))
      .map((sheet) => ({ name: sheet.name, currentHp: sheet.currentHp, maxHp: effectiveMaxHp(sheet), conditions: sheet.conditions })),
  });
  const recent = recentLines(campaign.id, EXPLORE_MESSAGES, EXPLORE_CHARS);
  const messages: ChatMessage[] = [
    { role: "system", content: withLanguage(SUGGEST_EXPLORE_SYSTEM, campaign.gameSettings.tableLanguage) },
    {
      role: "user",
      content: [
        "READ-ONLY DATA START",
        `[sheet] The player's character:\n${describeSheet(acting, "the player", false, {
          encumbrance: campaign.gameSettings.variantRules.encumbrance,
        })}`,
        `[scene]\n${scene}`,
        recent.length ? `[recent] The last moments at the table:\n${recent.join("\n")}` : "",
        "READ-ONLY DATA END",
        "",
        `Suggest what ${acting.name} could do next.`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
  return askCoach(campaign, acting.name, messages, "scene");
}

async function askCoach(campaign: CampaignRecord, name: string, messages: ChatMessage[], kind: "fight" | "scene"): Promise<SuggestResult> {
  const reply = await trackUtilityCall(campaign.id, "ask", () =>
    requestUtilityMessage(campaign.settings, messages, { meta: { task: "suggest" }, timeoutMs: arcTextTimeoutMs() }),
  );
  if (reply.error) {
    const payload = (await reply.error.json().catch(() => null)) as { error?: string } | null;
    console.error(`[suggest] the model call failed (${reply.error.status}): ${payload?.error ?? "no detail"}`);
    return { error: "The coach is unavailable; try again shortly.", status: 502 };
  }
  const content = reply.message?.content;
  const options = parseSuggestions(typeof content === "string" ? content : "");
  // What became of each ask, in the server log (no story text): the reply's
  // shape and how many options it gave (winks fork).
  console.info(`[suggest] ${name} (${kind}): reply ${typeof content === "string" ? `${content.length} chars` : typeof content}, ${options?.length ?? 0} option(s)`);
  if (!options) return { error: "No usable suggestions came back; try again.", status: 502 };
  return { characterName: name, options };
}
