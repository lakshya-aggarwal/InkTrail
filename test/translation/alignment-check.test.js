import assert from 'node:assert/strict';
import test from 'node:test';
import { alignmentProblem } from '../../src/translation/alignment-check.js';
import { checkTranslationQuality } from '../../src/translation/quality-checker.js';

// Alternating long and short lines, the way dialogue runs: each English length tracks its own Chinese.
const source = Array.from({ length: 12 }, (_, i) => '字'.repeat(i % 2 === 0 ? 60 : 8));
const aligned = source.map((text, index) => `line${index} `.padEnd(text.length * 2, 'x'));

test('English that tracks its own Chinese is aligned', () => {
  assert.equal(alignmentProblem(source, aligned), null);
});

test('a run of English moved by one paragraph is flagged with where it starts', () => {
  const shifted = [...aligned.slice(0, 4), ...aligned.slice(3, 11)];
  assert.match(alignmentProblem(source, shifted), /shifted by one paragraph from paragraph \d+/);
});

test('mismatched counts are left to the segment-gap check, and the checker reports the shift as a finding', () => {
  assert.equal(alignmentProblem(source, aligned.slice(1)), null);
  const shifted = [...aligned.slice(0, 4), ...aligned.slice(3, 11)];
  const findings = checkTranslationQuality({ originalChinese: source.join('\n\n'), paragraphs: shifted });
  assert.ok(findings.some((finding) => finding.kind === 'misaligned_translation'));
});
