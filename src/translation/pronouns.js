// Some authors write 它/祂 for people, gods and other beings that think or speak, and a translation model copies that
// as "it". Ported from the legacy reader, where it is opt-in per novel: the model only answers word by word and code does
// the swap, so nothing but those pronouns can change.
const IT_WORD = /\b(?:it(?!\s+(?:seem|appear)|\s+(?:weren|wasn).t\s+for)|its|itself)\b/gi;
export const HUMAN_PRONOUNS = { it: ['he', 'him', 'she', 'her'], its: ['his', 'her', 'hers'], itself: ['himself', 'herself'] };
export const PRONOUN_WORDS = ['it', 'its', 'itself', ...new Set(Object.values(HUMAN_PRONOUNS).flat())];
const BATCH = 10;

// “它” in quotation marks is a hidden being the story refuses to name, where "It" is what the author means. Telling the
// model about it made it call everyone that being, so those paragraphs are left out. Returns paragraph indexes.
export function pronounCandidates(sourceSegments, paragraphs) {
  const near = (index, pattern) => sourceSegments.slice(Math.max(0, index - 2), index + 3).some((text) => pattern.test(text));
  return paragraphs.flatMap((english, index) => (english.search(IT_WORD) !== -1 && near(index, /[它祂]/) && !near(index, /“[它祂]”/) ? [index] : []));
}

// answers maps the number of each it/its/itself (counted from firstId) to a word; anything but a valid swap is ignored.
export function replaceItWords(english, firstId, answers) {
  let id = firstId;
  return english.replace(IT_WORD, (word) => {
    const to = answers.get(id);
    id += 1;
    if (!HUMAN_PRONOUNS[word.toLowerCase()].includes(to)) return word;
    return word[0] === word[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to;
  });
}

// The paragraph before is shown too: that is often where the character is named. Numbers each word to check.
export function pronounPrompt({ sourceSegments, paragraphs, indexes, femaleNames = [] }) {
  const firstIds = new Map();
  let nextId = 1;
  const lines = [...new Set(indexes.flatMap((index) => [index - 1, index]))].filter((index) => index >= 0).sort((a, b) => a - b).map((index) => {
    if (!indexes.includes(index)) return `Chinese: ${sourceSegments[index]}\nEnglish: ${paragraphs[index]}`;
    firstIds.set(index, nextId);
    return `Chinese: ${sourceSegments[index]}\nEnglish: ${paragraphs[index].replace(IT_WORD, (word) => `[${nextId++}:${word}]`)}`;
  });
  const text = lines.join('\n');
  const prompt = [
    'Check pronouns in an English translation of a Chinese webnovel. This author often writes 它 or 祂 for people, gods and other beings that think or speak, as well as for things.',
    'Each it/its/itself to check is numbered in the English, like [3:its]. For each number, work out what that word refers to, using the Chinese and the paragraphs around it, then give the word it should be.',
    '- A character (person, god, ancestor, or any being that thinks or speaks): he, him, his or himself; she, her, hers or herself if the character is female.',
    "- An object, place, force, bloodline, lineage, technique or situation, or an empty 'it' as in 'it is said': keep it, its or itself.",
    'refersTo is the name of who or what the word refers to.',
    ...(femaleNames.length > 0 ? [`Female characters: ${femaleNames.join(', ')}.`] : []),
    '',
    text
  ].join('\n');
  return { prompt, firstIds, count: nextId - 1 };
}

// decide({ prompt }) resolves to Map number -> word. Never throws; a batch the model skipped part of is still applied.
export async function repairPronouns({ sourceSegments, paragraphs, femaleNames, decide }) {
  const candidates = pronounCandidates(sourceSegments, paragraphs);
  const result = [...paragraphs];
  try {
    for (let start = 0; start < candidates.length; start += BATCH) {
      const { prompt, firstIds } = pronounPrompt({ sourceSegments, paragraphs: result, indexes: candidates.slice(start, start + BATCH), femaleNames });
      const answers = await decide(prompt);
      for (const [index, firstId] of firstIds) result[index] = replaceItWords(result[index], firstId, answers);
    }
  } catch {
    // Paragraphs already corrected stand.
  }
  return { paragraphs: result, repaired: result.some((paragraph, index) => paragraph !== paragraphs[index]) };
}
