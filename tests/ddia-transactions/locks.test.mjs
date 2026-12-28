// Проверка рассказа о двухфазной блокировке со страницы «Глава 7 — Транзакции».
// Замки после каждого шага сверены с sys.dm_tran_locks живого SQL Server 2022.
// Запуск из корня репозитория: node --test tests/ddia-transactions/locks.test.mjs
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
const { Locks } = vm.runInThisContext(`${script('model')}\n${script('stories')}\n${script('locks')}\n({ Locks })`);

/** Замки на строке одной фразой: «1:S 2:S» — обе прочитали, «1:S+X?» — держит замок на чтение и просит замок на запись. */
const [HELD, ASKED] = [{ read: 'S', write: 'X' }, { read: 'S?', write: 'X?' }];
const locksIn = ({ desks }) =>
  desks
    .map(({ holds, asks }, tx) => [HELD[holds], ASKED[asks]].filter(Boolean).join('+') && `${tx + 1}:${[HELD[holds], ASKED[asks]].filter(Boolean).join('+')}`)
    .filter(Boolean)
    .join(' ');
const locksAfterEveryEvent = (plot) => Array.from({ length: Locks.eventsIn(plot) }, (_, index) => locksIn(Locks.scene({ plot, shown: index + 1 })));

test('scene_Should_HoldTheSameLocksAsSqlServer_When_BothCashiersReadBeforeEitherWrites', () => {
  assert.deepEqual(locksAfterEveryEvent('both'), ['1:S', '1:S 2:S', '1:S+X? 2:S', '1:S+X?', '1:X', '', '2:S', '2:X', '']);
});

test('scene_Should_MakeAReaderWaitForTheWriter_When_TheSecondCashierComesLater', () => {
  assert.deepEqual(locksAfterEveryEvent('late'), ['1:S', '1:X', '1:X 2:S?', '2:S?', '2:S', '2:X', '']);
});

test('scene_Should_MakeAWriterWaitForTheReader_When_TheSecondCashierOnlyLooks', () => {
  assert.deepEqual(locksAfterEveryEvent('report'), ['1:S', '1:S 2:S', '1:S+X? 2:S', '1:S+X?', '1:X', '']);
});

test('scene_Should_LeaveNoLocksAfterReading_When_TheyAreReleasedAtOnce', () => {
  assert.deepEqual(locksAfterEveryEvent('early'), ['', '', '1:X', '1:X 2:X?', '2:X?', '2:X', '']);
});

test('scene_Should_TellWhatEachCashierKnowsAndWants_And_WhatIsInTheRow', () => {
  const at = (shown) => {
    const { row, desks } = Locks.scene({ plot: 'both', shown });
    return { row, desks: desks.map(({ state, knows, wants, wrote }) => ({ state, knows, wants, wrote })) };
  };
  const nothing = { knows: null, wants: null, wrote: null };

  assert.deepEqual(at(0), { row: { value: 10, draft: null }, desks: [{ ...nothing, state: 'idle' }, { ...nothing, state: 'idle' }] });
  assert.deepEqual(at(3), { row: { value: 10, draft: null }, desks: [{ ...nothing, state: 'waiting', knows: 10, wants: 8 }, { ...nothing, state: 'active', knows: 10 }] });
  assert.deepEqual(at(5), { row: { value: 10, draft: 8 }, desks: [{ ...nothing, state: 'active', knows: 10, wrote: 8 }, { ...nothing, state: 'aborted' }] });
  assert.deepEqual(at(9), { row: { value: 5, draft: null }, desks: [{ ...nothing, state: 'finished', knows: 10, wrote: 8 }, { ...nothing, state: 'finished', knows: 8, wrote: 5 }] });
});

test('scene_Should_ShowBothCashiersWaitingForEachOther_Before_TheDatabaseBreaksTheTie', () => {
  const tied = Locks.scene({ plot: 'both', shown: 3, isTie: true });

  assert.equal(locksIn(tied), '1:S+X? 2:S+X?');
  assert.deepEqual(tied.desks.map(({ state, wants }) => [state, wants]), [['waiting', 8], ['waiting', 7]]);
});

test('scene_Should_EndWithTheSameStockAsSqlServer', () => {
  const left = ['both', 'late', 'early', 'report'].map((plot) => Locks.scene({ plot, shown: Locks.eventsIn(plot) }).row.value);

  assert.deepEqual(left, [5, 5, 7, 8]);
});

/** Дорожка кассы одной строкой: действия с номерами кадров, после черты полосы замков. */
const laneOf = ({ takes, bars }) => {
  const span = ({ from, to }) => (from === to ? `${from}` : `${from}-${to}`);
  return `${takes.map((take) => `${take.kind}${take.value === null ? '' : ` ${take.value}`} ${span(take)}`).join(', ')} | ${bars.map((bar) => `${bar.mode} ${span(bar)}`).join(', ')}`;
};

test('film_Should_StretchEveryLockUntilItsTransactionEnds', () => {
  assert.deepEqual(Locks.film({ plot: 'both', shown: 9 }).map(laneOf), [
    'read 10 1, wait 8 3-4, write 8 5, commit 6 | read 1-4, write 5',
    'read 10 2, abort 4, read 8 7, write 5 8, commit 9 | read 2-3, read 7, write 8',
  ]);
  assert.deepEqual(Locks.film({ plot: 'late', shown: 7 }).map(laneOf), [
    'read 10 1, write 8 2, commit 4 | read 1, write 2-3',
    'wait 3-4, read 8 5, write 5 6, commit 7 | read 5, write 6',
  ]);
});

test('film_Should_ShowTheTieAsAMomentWhenBothWait', () => {
  assert.deepEqual(Locks.film({ plot: 'both', shown: 3, isTie: true }).map(laneOf), ['read 10 1, wait 8 3-4 | read 1-4', 'read 10 2, wait 7 4 | read 2-4']);
});

test('film_Should_DropReadLocksAtOnce_When_NobodyKeepsThem', () => {
  assert.deepEqual(Locks.film({ plot: 'early', shown: 7 }).map(laneOf), ['read 10 1, write 8 3, commit 5 | write 3-4', 'read 10 2, wait 7 4-5, write 7 6, commit 7 | write 6']);
});

test('story_Should_AddOneLockEventPerStep', () => {
  assert.deepEqual(Locks.STORY.map(({ view }) => locksIn(Locks.scene(view))), ['', '1:S', '1:S 2:S', '1:S+X? 2:S', '1:S+X? 2:S+X?', '1:S+X?', '1:X', '', '']);
  assert.equal(Locks.scene(Locks.STORY.at(-1).view).row.value, 5);
});

test('cases_Should_AskBeforeTheOutcomeIsVisible_And_HaveOneTrueAnswer', () => {
  const asked = Locks.CASES.map(({ id, asked: view, options, right }) => [id, locksIn(Locks.scene(view)), options[right]]);

  assert.deepEqual(asked, [
    ['late', '1:X', 'Подождёт и получит 8'],
    ['early', '', '7'],
    ['report', '1:S 2:S', 'Подождёт конца отчёта'],
  ]);
});

test('cases_Should_ShowTheFinishedStory_When_TheReaderHasAnswered', () => {
  const finished = Locks.CASES.map(({ answered }) => Locks.scene(answered)).map(({ row, desks }) => [row.value, ...desks.map(({ state }) => state)]);

  assert.deepEqual(finished, [
    [5, 'finished', 'finished'],
    [7, 'finished', 'finished'],
    [8, 'finished', 'finished'],
  ]);
});

test('phases_Should_TakeLocksFirst_And_ReleaseThemTogetherAtTheEnd', () => {
  assert.deepEqual(Locks.phases({ plot: 'both', shown: 5 }), { takes: { from: 1, to: 5 }, releases: null });
  assert.deepEqual(Locks.phases({ plot: 'both', shown: 9 }), { takes: { from: 1, to: 5 }, releases: 6 });
  assert.deepEqual(Locks.phases({ plot: 'late', shown: 7 }), { takes: { from: 1, to: 3 }, releases: 4 });
});

test('phases_Should_NotExist_When_ReadLocksAreDroppedAtOnce', () => {
  assert.equal(Locks.phases({ plot: 'early', shown: 7 }), null);
  assert.equal(Locks.phases({ plot: 'both', shown: 0 }), null);
});
