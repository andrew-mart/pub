// Проверка раздела «Откуда SELECT знает, кто закончил» со страницы «Глава 7 — Транзакции».
// Запуск из корня репозитория: node --test tests/ddia-transactions/reader.test.mjs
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
const { Model, Reader } = vm.runInThisContext(`${script('model')}\n${script('reader')}\n({ Model, Reader })`);

/** События одной строкой: «write 400, commit, write 40» — завели цену, зафиксировали, поменяли и ещё не закончили. */
const events = (line) => line.split(', ').filter(Boolean).map((words) => {
  const [does, value] = words.split(' ');
  return value === undefined ? { does } : { does, value: Number(value) };
});
/** Цены в таблице: «400 создала 100, заменила 101». */
const signed = ({ versions }) => versions.map(({ value, createdBy, replacedBy }) => `${value} создала ${createdBy}${replacedBy === null ? '' : `, заменила ${replacedBy}`}`);

test('replay_Should_IssueNumbersInOrder_And_SignEveryPriceWithThem', () => {
  const base = Reader.replay(events('write 400, commit, write 40'));

  assert.deepEqual(signed(base), ['400 создала 100, заменила 101', '40 создала 101']);
  assert.equal(base.next, 102);
});

test('commit_Should_MoveTheNumberFromTheRunningListToTheLog_And_LeaveThePriceUntouched', () => {
  const before = Reader.replay(events('write 400'));
  const after = Reader.replay(events('write 400, commit'));

  assert.deepEqual([before.running, before.log], [[100], {}]);
  assert.deepEqual([after.running, after.log], [[], { 100: 'committed' }]);
  assert.deepEqual(signed(after), signed(before));
});

test('rollback_Should_LeaveBothPricesInTheTable_And_LetTheNextWriterReplaceTheOldOne', () => {
  assert.deepEqual(signed(Reader.replay(events('write 400, commit, write 40, rollback'))), ['400 создала 100, заменила 101', '40 создала 101']);
  assert.deepEqual(signed(Reader.replay(events('write 400, commit, write 40, rollback, write 450'))), ['400 создала 100, заменила 102', '40 создала 101', '450 создала 102']);
});

test('crash_Should_EmptyTheRunningList_And_KeepTheLogAndThePrices', () => {
  const before = Reader.replay(events('write 400, commit, write 40'));
  const after = Reader.replay(events('write 400, commit, write 40, crash'));

  assert.deepEqual([after.running, after.log, after.next], [[], { 100: 'committed' }, 102]);
  assert.deepEqual(signed(after), signed(before));
});

/** Что вернёт SELECT: снимок он делает на слове «select», а до нашей цены доходит к концу строки. */
const answer = (line) => {
  const { snapshot, log, versions } = Reader.replay(events(line));
  return Reader.read({ snapshot, log, versions }).map(({ why }, index) => (why === 'visible' ? versions[index].value : null)).filter((value) => value !== null);
};

test('read_Should_ReturnThePreviousPrice_When_TheWriterIsStillRunning', () => {
  assert.deepEqual(answer('write 400, commit, write 40, select'), [400]);
});

test('read_Should_ReturnTheNewPrice_When_TheWriterCommittedBeforeTheSnapshot', () => {
  assert.deepEqual(answer('write 400, commit, write 40, commit, select'), [40]);
});

test('read_Should_TreatThePriceOfAnAbortedTransactionAsGarbage', () => {
  assert.deepEqual(answer('write 400, commit, write 40, rollback, select'), [400]);
});

test('read_Should_CountATransactionLostInACrashAsAborted_Because_TheLogSaysNothingAboutIt', () => {
  assert.deepEqual(answer('write 400, commit, write 40, crash, select'), [400]);
});

test('read_Should_BelieveItsSnapshot_When_TheWriterCommitsWhileSelectIsStillReading', () => {
  assert.deepEqual(answer('write 400, commit, write 40, select, commit'), [400]);
});

test('read_Should_NotSeeATransactionThatBeganAfterTheSnapshot_Even_When_TheLogSaysItIsCommitted', () => {
  assert.deepEqual(answer('write 400, commit, write 40, commit, select, write 450, commit'), [40]);
  assert.deepEqual(answer('write 400, commit, write 40, select, commit, write 450, commit'), [400]);
});

test('write_Should_WaitForTheRowLock_And_LandAsSoonAsTheFirstWriterFinishes', () => {
  const waiting = Reader.replay(events('write 400, commit, write 40, write 450'));
  const landed = Reader.replay(events('write 400, commit, write 40, write 450, commit'));
  const landedAfterRollback = Reader.replay(events('write 400, commit, write 40, write 450, rollback'));

  assert.deepEqual([waiting.running, signed(waiting)], [[101, 102], ['400 создала 100, заменила 101', '40 создала 101']]);
  assert.deepEqual([landed.running, signed(landed)], [[102], ['400 создала 100, заменила 101', '40 создала 101, заменила 102', '450 создала 102']]);
  assert.deepEqual(signed(landedAfterRollback), ['400 создала 100, заменила 102', '40 создала 101', '450 создала 102']);
});

/** Что SELECT выяснил о номерах на каждой цене: «100 committed, 101 running → visible». */
const learned = (line) => {
  const { snapshot, log, versions } = Reader.replay(events(line));
  return Reader.read({ snapshot, log, versions }).map(({ creator, replacer, why }) => `${[creator, replacer].filter((each) => each !== null).map(({ xid, fate }) => `${xid} ${fate}`).join(', ')} → ${why}`);
};

test('read_Should_TellWhatItLearnedAboutEachNumber_And_NotLookFurtherThanItNeeds', () => {
  assert.deepEqual(learned('write 400, commit, write 40, select'), ['100 committed, 101 running → visible', '101 running → early']);
  assert.deepEqual(learned('write 400, commit, write 40, commit, select'), ['100 committed, 101 committed → replaced', '101 committed → visible']);
  assert.deepEqual(learned('write 400, commit, write 40, crash, select'), ['100 committed, 101 lost → visible', '101 lost → garbage']);
  assert.deepEqual(learned('write 400, commit, write 40, select, commit, write 450, commit'), ['100 committed, 101 running → visible', '101 running → early', '102 later → early']);
});

/** Плёнка одной строкой: «100: 1–2 committed» — транзакция заняла кадры с первого по второй и зафиксировалась. */
const filmed = (line) => {
  const { runs, selects } = Reader.film(events(line));
  const place = ({ from, to }) => (from === to ? `${from}` : `${from}–${to}`);
  return [...runs.map((run) => `${run.xid}: ${place(run)} ${run.end ?? 'ещё идёт'}`), ...selects.map((select) => `SELECT: ${place(select)}`)];
};

test('film_Should_StretchEachTransactionFromItsFirstWriteToItsEnd', () => {
  assert.deepEqual(filmed('write 400, commit, write 40'), ['100: 1–2 committed', '101: 3 ещё идёт']);
  assert.deepEqual(filmed('write 400, commit, write 40, select, rollback, select'), ['100: 1–2 committed', '101: 3–5 aborted', 'SELECT: 4', 'SELECT: 6']);
  assert.deepEqual(filmed('write 400, commit, write 40, select, crash, select'), ['100: 1–2 committed', '101: 3–5 lost', 'SELECT: 4', 'SELECT: 6']);
});

test('film_Should_StretchALongSelectFromItsSnapshotToTheMomentItReachesThePrice', () => {
  assert.deepEqual(filmed('write 400, commit, write 40, select, commit, look'), ['100: 1–2 committed', '101: 3–5 committed', 'SELECT: 4–6']);
});

test('set_Should_WriteAndCommitInASingleMoment', () => {
  assert.deepEqual(filmed('write 400, commit, write 40, select, commit, set 450, look'), ['100: 1–2 committed', '101: 3–5 committed', '102: 6 committed', 'SELECT: 4–7']);
  assert.deepEqual(learned('write 400, commit, write 40, select, commit, set 450, look'), learned('write 400, commit, write 40, select, commit, write 450, commit'));
});

/** Повторяемая случайность: одинаковое зерно даёт одинаковые раунды. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}
const firstRounds = (count, seed = 1) => {
  const deck = Reader.rounds(randomFrom(seed));
  return Array.from({ length: count }, () => deck.next().value);
};
/** Чем для SELECT кончились транзакции, создавшие вторую и третью цену. */
const fatesIn = (round) => {
  const { snapshot, log, versions } = Reader.replay(round);
  return Reader.read({ snapshot, log, versions }).slice(1).map(({ creator }) => `${creator.fate}${log[creator.xid] === undefined ? '' : `/${log[creator.xid]}`}`).join(' + ');
};
const answerOf = (round) => {
  const { snapshot, log, versions } = Reader.replay(round);
  return versions.filter((_, index) => Reader.read({ snapshot, log, versions })[index].why === 'visible').map(({ value }) => value);
};

test('rounds_Should_BeginWithFourChosenLessons', () => {
  const lessons = firstRounds(4);

  assert.deepEqual(lessons.map(fatesIn), ['committed/committed + running', 'committed/committed + running/committed', 'aborted/aborted + committed/committed', 'running/committed + later/committed']);
  assert.deepEqual(lessons.map(answerOf), [[350], [350], [300], [400]]);
});

test('rounds_Should_DealEveryPossiblePairOfFates_BeforeRepeatingAny', () => {
  const deck = firstRounds(39);
  const seen = new Set(deck.map((round) => round.map(({ does }) => does).join(' ')));
  const fates = new Set(deck.map(fatesIn));

  assert.equal(seen.size, 39);
  for (const first of ['committed/committed', 'aborted/aborted', 'lost'])
    for (const second of ['committed/committed', 'aborted/aborted', 'lost', 'running/committed', 'running/aborted', 'running', 'later/committed', 'later/aborted', 'later'])
      assert.ok(fates.has(`${first} + ${second}`), `${first} + ${second}`);
  for (const first of ['running/committed', 'running/aborted'])
    for (const second of ['running/committed', 'running/aborted', 'running', 'later/committed', 'later/aborted', 'later'])
      assert.ok(fates.has(`${first} + ${second}`), `${first} + ${second}`);
});

/** Та же цена другим путём: не по снимку и журналу, а по времени на плёнке, моделью остальных схем страницы. */
const answerByTime = (round) => {
  const { runs, selects } = Reader.film(round);
  const transactions = runs.map(({ xid, from, to, end }) => ({ id: xid, start: from, end: end === null ? Infinity : to, state: end === 'committed' ? 'committed' : 'aborted' }));
  const versions = Reader.replay(round).versions.map(({ value, createdBy, replacedBy }) => ({ value, createdBy, deletedBy: replacedBy }));
  return Model.versionsAt({ transactions, versions }, selects[0].from).filter(({ why }) => why === 'visible').map(({ value }) => value);
};

test('rounds_Should_HaveOneRightAnswer_And_ItIsThePriceThatWasTrueAtTheMomentOfTheSnapshot', () => {
  const deck = firstRounds(39 * 3);
  const wrong = deck.filter((round) => answerOf(round).length !== 1 || answerOf(round)[0] !== answerByTime(round)[0]);

  assert.deepEqual(wrong.slice(0, 2), []);
  assert.ok(new Set(deck.map((round) => answerOf(round)[0])).size > 3, 'цены в раундах должны различаться');
});

/* ---------- История по шагам ---------- */

const lineOf = ({ events: list }) => list.map(({ does, value }) => [does, value].filter((part) => part !== undefined).join(' ')).join(', ');

test('story_Should_StartFromAnEmptyBase_And_AddOneEventPerClick', () => {
  const [first, ...rest] = Reader.STORY;

  assert.equal(lineOf(first), '');
  assert.equal(lineOf(Reader.STORY.at(-1)), 'write 400, commit, write 40, select');
  rest.forEach((step, index) => {
    const before = lineOf(Reader.STORY[index]);
    assert.ok(lineOf(step).startsWith(before) && step.events.length - Reader.STORY[index].events.length <= 1, `шаг ${index + 1}: было «${before}», стало «${lineOf(step)}»`);
  });
});

/** Номера транзакций, о которых говорит текст. Цены на странице меньше ста или круглые от двухсот. */
const numbersIn = (...texts) => [...texts.join(' ').matchAll(/(?<!\d)1\d\d(?!\d)/g)].map(([number]) => Number(number));
const scenes = () => [
  ...Reader.STORY.map(({ title, text, next, events: list }) => ({ name: title, said: [title, text, next], list })),
  ...Reader.ENDINGS.map(({ name, title, question, lesson, events: list }) => ({ name, said: [title, question, lesson], list })),
];

test('story_Should_NeverMentionANumberThatTheCounterHasNotReached', () => {
  const early = scenes().flatMap(({ name, said, list }) => numbersIn(...said).filter((number) => number > Reader.replay(list).next).map((number) => `${name}: ${number}`));

  assert.deepEqual(early, []);
  assert.ok(numbersIn(...scenes().flatMap(({ said }) => said)).length > 15);
});

test('endings_Should_ContinueTheSameStory_And_AskAboutThePriceThatPostgresWouldReturn', () => {
  const told = lineOf(Reader.STORY.at(-1));

  assert.deepEqual(Reader.ENDINGS.filter((ending) => !lineOf(ending).startsWith(told)).map(({ id }) => id), []);
  assert.deepEqual(Object.fromEntries(Reader.ENDINGS.map(({ id, events: list }) => [id, answerOf(list)])), { commit: [40], rollback: [400], crash: [400], during: [400], later: [400] });
});

const round = (situation, prices = [400, 350, 300]) => {
  const left = [...prices];
  return situation.split(' ').map((does) => (does === 'set' || does === 'write' ? { does, value: left.shift() } : { does }));
};

test('explain_Should_SayWhoSetTheRightPrice_And_WhyTheNextOneDidNotReplaceIt', () => {
  const said = (situation) => Reader.explain(round(situation));

  assert.match(said('set write commit write select look'), /^350 ₽ поставила 101.*зафиксирована.*102.*на снимке ещё работает/);
  assert.match(said('set write commit write select commit look'), /102 в журнале уже зафиксирована, но верят снимку/);
  assert.match(said('set write commit select write commit look'), /102 началась уже после снимка/);
  assert.match(said('set write commit write rollback select'), /102 прервана/);
  assert.match(said('set write commit write crash select'), /о 102 в журнале ни слова/);
  assert.match(said('set write rollback write commit select'), /^300 ₽ поставила 102.*Её никто не заменил/);
});
