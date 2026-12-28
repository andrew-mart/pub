// Проверка чисел, которые названы в тексте страницы «Глава 7 — Транзакции»: текст не должен разойтись с моделью.
// Запуск из корня репозитория: node --test tests/ddia-transactions/stories.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const page = readFileSync(new URL('../../docs/ddia/transactions/index.html', import.meta.url), 'utf8');
const script = (id) => {
  const source = new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`).exec(page)?.[1];
  if (source === undefined) throw new Error(`На странице нет <script id="${id}">`);
  return source;
};
const { Model, Stories } = vm.runInThisContext(`${script('model')}\n${script('stories')}\n({ Model, Stories })`);

/** Сколько порядков шагов дали указанный исход. */
const count = (outcome, storyId, level, variant = 'naive') => {
  const { seed, variants, isRight } = Stories[storyId];
  return Model.explore({ seed, programs: variants[variant].programs }, level, isRight).filter((mix) => mix.outcome === outcome).length;
};

test('stories_Should_BreakExactlyAsOftenAsTheTextSays', () => {
  assert.equal(count('broken', 'stock', 'readCommitted'), 18);
  assert.equal(count('broken', 'stock', 'snapshotMysql'), 18);
  assert.equal(count('broken', 'exits', 'snapshot'), 18);
  assert.equal(count('broken', 'cash', 'readCommitted'), 3);
  assert.equal(count('aborted', 'exits', 'twoPhase'), 12);
});

test('stories_Should_NeverBreak_When_TheTextPromisesProtection', () => {
  const promises = [
    ['price', 'naive', ['readCommitted', 'snapshot', 'ssi']],
    ['posters', 'naive', ['readUncommitted', 'readCommitted', 'snapshot', 'ssi']],
    ['cash', 'naive', ['snapshot', 'ssi']],
    ['stock', 'naive', ['snapshot', 'ssi']],
    ['stock', 'atomic', ['readCommitted', 'snapshot', 'snapshotMysql']],
    ['stock', 'forUpdate', ['readCommitted', 'snapshot', 'snapshotMysql']],
    ['stock', 'compareAndSet', ['readCommitted', 'snapshot', 'snapshotMysql']],
    ['exits', 'forUpdate', ['readCommitted', 'snapshot']],
    ['exits', 'naive', ['serial', 'twoPhase', 'ssi']],
    ['hall', 'constraint', ['readCommitted', 'snapshot']],
    ['hall', 'slots', ['readCommitted']],
    ['hall', 'naive', ['serial', 'twoPhase', 'ssi']],
  ];
  const broken = promises.flatMap(([story, variant, levels]) =>
    levels.filter((level) => count('broken', story, level, variant) > 0).map((level) => `${story} / ${variant} / ${level}`),
  );

  assert.deepEqual(broken, []);
});

test('stories_Should_StillBreak_When_TheTextWarnsThatTheRemedyIsNotEnough', () => {
  assert.ok(count('broken', 'hall', 'readCommitted', 'forUpdate') > 0);
  assert.ok(count('broken', 'hall', 'snapshot', 'slots') > 0);
});
