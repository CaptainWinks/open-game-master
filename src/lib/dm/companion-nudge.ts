// A named companion beat for this turn (winks fork, DM_COMPANION_PLAY=1).
//
// The companion rules alone asked the GM to roll a companion's uncertain
// deeds, and in Sonnet runs it never did: companion deeds were invented in
// the closing narration call, which offers no tools, so they were narrated
// as successes (ROADMAP V22, 2026-12-05). This picks one companion in the
// scene who has not rolled lately and names them, their best skills and
// their characterId, in the turn-to-turn part of the prompt, ahead of the
// tool calls.

export type NudgeSkill = { label: string; bonus: number };

export type NudgeCompanion = {
  id: string;
  name: string;
  skills: NudgeSkill[];
};

// The companion to give a beat: the first, in party order, with no roll
// among the recent rolls. Once they have rolled they drop out for a while
// and the next quiet one is named. Null when every companion here rolled
// lately.
export function pickNudgeCompanion(
  companions: NudgeCompanion[],
  recentRollCharacterIds: Array<string | null>,
): NudgeCompanion | null {
  const rolled = new Set(recentRollCharacterIds.filter(Boolean));
  return companions.find((companion) => !rolled.has(companion.id)) ?? null;
}

function signed(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}

export function companionNudgeText(companion: NudgeCompanion): string {
  const best = [...companion.skills]
    .sort((a, b) => b.bonus - a.bonus)
    .slice(0, 3)
    .map((skill) => `${skill.label} ${signed(skill.bonus)}`)
    .join(", ");
  return [
    `Companion beat this turn: ${companion.name} [${companion.id}] has not rolled lately.`,
    `Before you narrate, give ${companion.name} something to do in this scene that suits them (best skills: ${best}; or a spell or feature on their sheet).`,
    `If its outcome is uncertain, call request_roll with characterId ${companion.id} now, before the narration, and narrate what the roll decides.`,
    `Not in place of a player's own check or choice; skip it only if nothing in the scene fits.`,
  ].join(" ");
}
