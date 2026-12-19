// History start in steps (winks fork, DM_HISTORY_STEP_TOKENS). The prompt
// keeps the newest transcript lines up to a token allowance (fitHistory), so
// once a game's history is past it, every new turn drops the oldest line or
// two and rewrites the "lines left out" note. For a hosted prompt cache that
// is a new prefix every turn: the whole transcript is written to the cache
// again (measured on Claude 2026-12-19: about 12K tokens a player turn in a
// long game, where a turn adds 1K to 2K).
//
// With a step set, the history starts only at fixed points: a line whose
// start, counted in tokens from the first line no summary covers, is in a
// later step than the line before it. The start moves only when the newest
// lines need room past the next point, so it stays put for several turns and
// the transcript is read from the cache instead. The prompt then holds about
// one step less than the allowance at the least. Off (no change) when unset.
import { estimateTokens, type HistoryEntry, type HistoryFit } from "./context-budget.ts";

export function historyStepTokens(): number {
  const raw = Number.parseInt(process.env.DM_HISTORY_STEP_TOKENS ?? "", 10);
  return Number.isFinite(raw) && raw >= 256 ? raw : 0;
}

// The first index at or after `start` that begins a step, or -1.
export function stepAnchorFrom(entries: readonly HistoryEntry[], start: number, step: number): number {
  let before = 0;
  let previousStart = -1;
  for (let index = 0; index < entries.length; index += 1) {
    const isAnchor = index === 0 || Math.floor(before / step) > Math.floor(previousStart / step);
    if (index >= start && isAnchor) return index;
    previousStart = before;
    before += estimateTokens(entries[index].text);
  }
  return -1;
}

export function stepHistoryStart<F extends HistoryFit & { clipped: boolean }>(
  fit: F,
  entries: readonly HistoryEntry[],
  step: number = historyStepTokens(),
): F {
  if (!step || fit.dropped <= 0 || fit.clipped || !fit.kept.length) return fit;
  const start = entries.length - fit.kept.length;
  // Only a plain run of the newest lines: when fitHistory kept an older
  // narration line (no GM line fit), it is left as it is.
  if (start < 0 || fit.kept.some((entry, index) => entry !== entries[start + index])) return fit;
  const anchor = stepAnchorFrom(entries, start, step);
  if (anchor <= start || anchor >= entries.length) return fit;
  const kept = entries.slice(anchor);
  const tokens = kept.reduce((sum, entry) => sum + estimateTokens(entry.text), 0);
  // Never past a step and a half less than fit, and never without a GM line.
  if (tokens < fit.tokens - step * 1.5 || !kept.some((entry) => entry.gm)) return fit;
  return { ...fit, kept, dropped: entries.length - kept.length, tokens };
}
