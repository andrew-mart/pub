// Проверка английской версии: страница рисует то же самое, называет те же числа и нигде не переходит на русский.
// Запуск из корня репозитория: node --test tests/ddia-transactions/english.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modules, reachableSteps } from './chapter.mjs';

const NAMES = ['Model', 'Stories', 'Locks', 'Hood', 'Reader', 'Figures'];
const [russian, english] = [modules(NAMES), modules(NAMES, { EN: true })];

const hasRussian = (text) => /[а-яё]|\d\s?₽/i.test(text);
/** Транзакции и числа, о которых говорит текст. Порядок слов у языков разный, поэтому список отсортирован. */
const facts = (text) => (text.match(/T[12]|\d+/g) ?? []).sort().join(' ');
/** Рисунок без слов: разметка, координаты и цвета. */
const drawing = (html) => html.replace(/>[^<]*</g, '><').replace(/ (aria-label|title)="[^"]*"/g, '');

/** Одни и те же шаги на двух языках, пара за парой. */
function* stepsInBothLanguages() {
  const [ours, theirs] = [reachableSteps(russian), reachableSteps(english)];
  for (const step of ours) yield [step, theirs.next().value];
}
/** Что говорит о шаге сама история. Об ожидании и прерывании рассказывает уже не она. */
const told = ({ event, programs }) => {
  const step = programs[event.tx][event.step];
  if (['wait', 'abort', 'reject'].includes(event.type)) return '';
  return event.type === 'refuse' ? step.refusal : step.say(event.picture.seen[event.tx], event.value);
};

test('english_Should_ExplainEveryStepWithTheSameTransactionsAndNumbers', () => {
  const different = [];
  for (const [ours, theirs] of stepsInBothLanguages())
    for (const [kind, words] of [['под капотом', ({ explain }, step) => explain(step)], ['в истории', (_, step) => told(step)]]) {
      const [before, after] = [words(russian.Hood, ours), words(english.Hood, theirs)];
      if (hasRussian(after) || facts(before) !== facts(after)) different.push(`${kind} ${ours.where}: ${before} → ${after}`);
    }

  assert.deepEqual(different.slice(0, 5), []);
});

test('english_Should_DrawTheSamePictureOfEveryStep', () => {
  const different = [];
  for (const [ours, theirs] of stepsInBothLanguages())
    for (const [kind, draw] of [['экран', ({ Figures }, { story, event }) => Figures[story](event.picture)], ['база', ({ Hood }, step) => Hood.view(step)]]) {
      const [before, after] = [draw(russian, ours), draw(english, theirs)];
      if (hasRussian(after) || drawing(before) !== drawing(after)) different.push(`${kind} ${ours.where}`);
    }

  assert.deepEqual(different.slice(0, 5), []);
});

/** Все тексты внутри значения, что бы оно ни содержало. */
const textsIn = (value) => (typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : []);

test('english_Should_TellTheSameTales_And_AskTheSameQuestions', () => {
  const spoken = ({ Locks, Reader, Stories }) => [
    ...[Locks.STORY, Locks.CASES, Reader.STORY, Reader.ENDINGS].flatMap(textsIn),
    ...Object.values(Stories).flatMap(({ title, rule, actors, variants }) => textsIn({ title, rule, actors, labels: Object.values(variants).map(({ label }) => label) })),
  ];
  const [before, after] = [spoken(russian), spoken(english)];

  assert.ok(before.length > 100, `проверено текстов: ${before.length}`);
  assert.deepEqual(after.filter(hasRussian), []);
  assert.deepEqual(after.map(facts), before.map(facts));
});

test('english_Should_ExplainEveryRoundWithTheSameTransactionsAndNumbers', () => {
  /** 39 случаев: колода раздаёт их все, прежде чем повториться. */
  const explained = ({ Reader }) => {
    const deck = Reader.rounds(() => 0.5);
    return Array.from({ length: 39 }, () => Reader.explain(deck.next().value));
  };
  const [before, after] = [explained(russian), explained(english)];

  assert.deepEqual(after.filter(hasRussian), []);
  assert.deepEqual(after.map(facts), before.map(facts));
});
