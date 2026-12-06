// A named companion beat for this turn (winks fork, DM_COMPANION_PLAY=1).
//
// The companion rules alone asked the GM to roll a companion's uncertain
// deeds, and in Sonnet runs it never did: companion deeds were invented in
// the closing narration call, which offers no tools, so they were narrated
// as successes (ROADMAP V22, 2026-12-05). This picks one companion in the
// scene who has not rolled lately and names them, their best skills and
// their characterId, in the turn-to-turn part of the prompt, ahead of the
// tool calls.

export type NudgeCompanion = {
  id: string;
  name: string;
  skills: Record<string, number>;
};

// The companion to give a beat: one with no roll among the recent rolls,
// rotating on the newest roll so the same one is not named every turn once
// they have had theirs. Null when every companion here rolled lately.
export function pickNudgeCompanion(
  companions: NudgeCompanion[],
  recentRollCharacterIds: Array<string | null>,
  newestRollId: string | null,
): NudgeCompanion | null {
  const rolled = new Set(recentRollCharacterIds.filter(Boolean));
  const quiet = companions.filter((companion) => !rolled.has(companion.id));
  if (!quiet.length) return null;
  const ordered = [...quiet].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const turn = newestRollId ? [...newestRollId].reduce((sum, char) => sum + char.charCodeAt(0), 0) : 0;
  return ordered[turn % ordered.length];
}

function skillLabel(skill: string): string {
  return skill
    .split(/_|(?=[A-Z])/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function signed(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}

export function companionNudgeText(companion: NudgeCompanion): string {
  const best = Object.entries(companion.skills)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([skill, bonus]) => `${skillLabel(skill)} ${signed(bonus)}`)
    .join(", ");
  return [
    `Companion beat this turn: ${companion.name} [${companion.id}] has not rolled lately.`,
    `Before you narrate, give ${companion.name} something to do in this scene that suits them (best skills: ${best}; or a spell or feature on their sheet).`,
    `If its outcome is uncertain, call request_roll with characterId ${companion.id} now, before the narration, and narrate what the roll decides.`,
    `Not in place of a player's own check or choice; skip it only if nothing in the scene fits.`,
  ].join(" ");
}
