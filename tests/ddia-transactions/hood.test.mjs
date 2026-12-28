// Проверка слоя «Под капотом» на странице «Глава 7 — Транзакции»: у каждого шага есть картина базы и связное объяснение.
// Запуск из корня репозитория: node --test tests/ddia-transactions/hood.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modules, reachableSteps } from './chapter.mjs';

const { Model, Stories, Hood } = modules(['Model', 'Stories', 'Hood']);

const isBroken = (text) => typeof text !== 'string' || text.trim().length < 20 || /undefined|null|NaN|\[object/.test(text);

test('hood_Should_ExplainAndDrawEveryStepAReaderCanReach', () => {
  const broken = [];
  let checked = 0;
  for (const { where, story, programs, level, result, index } of reachableSteps({ Model, Stories })) {
    checked += 1;
    if (isBroken(Hood.explain({ story, programs, level, result, index }))) broken.push(`объяснение ${where}`);
    if (isBroken(Hood.view({ story, programs, level, result, index }))) broken.push(`картина ${where}`);
  }

  assert.ok(checked > 1000, `проверено шагов: ${checked}`);
  assert.deepEqual(broken.slice(0, 10), []);
});

const stepsOf = (story, variant, level, digits) => {
  const { seed, variants } = Stories[story];
  const { programs } = variants[variant];
  const result = Model.run({ seed, programs }, level, [...digits].map((digit) => Number(digit) - 1));
  return result.events.map((_, index) => Hood.explain({ story, programs, level, result, index }));
};

test('hood_Should_SayThatAWriterWaitsForTheEndOfTheOtherTransaction_And_WhyItDidNotHelp', () => {
  const steps = stepsOf('stock', 'naive', 'readCommitted', '121212');

  assert.match(steps[3], /101/);
  assert.match(steps[3], /COMMIT или ROLLBACK/);
  assert.match(steps[5], /от 10/);
});

test('hood_Should_TellTheFateOfTheSameWait_Differently_When_TheDatabaseDecidesDifferently', () => {
  assert.match(stepsOf('stock', 'naive', 'snapshot', '121212')[5], /40001/);
  assert.match(stepsOf('stock', 'naive', 'snapshotMysql', '121212')[5], /снимок T2 показывает 10/);
  assert.match(stepsOf('stock', 'atomic', 'readCommitted', '1212')[3], /уже от 8/);
});

test('hood_Should_SayHowAReaderLearnsWhetherTheOtherTransactionIsFinished', () => {
  assert.match(stepsOf('price', 'naive', 'readCommitted', '12122')[1], /101.*среди работающих/);
  assert.match(stepsOf('price', 'naive', 'readCommitted', '11222')[2], /журнал статусов.*прервана/);
  assert.match(stepsOf('stock', 'naive', 'readCommitted', '111222')[3], /журнал статусов.*зафиксирована/);
  assert.match(stepsOf('stock', 'naive', 'readCommitted', '111222')[2], /вычёркивает 101 из списка работающих/);
});
