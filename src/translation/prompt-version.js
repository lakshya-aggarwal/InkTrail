import { createHash } from 'node:crypto';

// Bump when the prompt or a repair pass changes in a way that should make old translations eligible for a rerun.
export const PROMPT_VERSION = 'inktrail-v2';

// A novel's style notes are part of the prompt, so editing them is a new prompt version for that novel.
export function promptVersionFor(profile) {
  const notes = typeof profile?.styleNotes === 'string' ? profile.styleNotes : '';
  return notes ? `${PROMPT_VERSION}+${createHash('sha256').update(notes).digest('hex').slice(0, 8)}` : PROMPT_VERSION;
}
