// Проверка модели базы данных со страницы «Глава 7 — Транзакции».
// Модель живёт в самой странице, в <script id="model">: тест вырезает её оттуда и запускает в node.
// Запуск из корня репозитория: node --test tests/ddia-transactions/model.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const page = readFileSync(new URL('../../docs/ddia/transactions/index.html', import.meta.url), 'utf8');
const source = /<script id="model">([\s\S]*?)<\/script>/.exec(page)?.[1];
if (source === undefined) throw new Error('На странице нет <script id="model">');
const Model = vm.runInThisContext(`${source}\nModel`);

/** Порядок шагов записан цифрами: '112' — два шага первой транзакции, затем шаг второй. */
const order = (digits) => [...digits].map((digit) => Number(digit) - 1);

/** На складе 10 пар. Первая транзакция выдаёт 2, вторая 3: прочитать остаток, записать разность, зафиксировать. */
const takeFromStock = (count) => [
  { op: 'read', key: 'stock', as: 'qty' },
  { op: 'write', key: 'stock', value: (seen) => seen.qty - count },
  { op: 'commit' },
];
const STOCK = { seed: { stock: 10 }, programs: [takeFromStock(2), takeFromStock(3)] };

test('run_Should_LoseTheFirstWrite_When_BothTransactionsReadBeforeEitherWrites', () => {
  const result = Model.run(STOCK, 'readCommitted', order('121212'));

  assert.equal(result.rows.stock, 7);
});

/** Первая транзакция ставит цену 40 и отменяет её, вторая продаёт билет по той цене, которую прочитала. */
const PRICE = {
  seed: { price: 400 },
  programs: [
    [{ op: 'write', key: 'price', value: () => 40 }, { op: 'rollback' }],
    [{ op: 'read', key: 'price', as: 'price' }, { op: 'write', key: 'sale', value: (seen) => seen.price }, { op: 'commit' }],
  ],
};

test('run_Should_ShowAnUncommittedValueToOthers_Only_When_TheLevelIsReadUncommitted', () => {
  const readBetweenWriteAndRollback = order('12122');

  assert.equal(Model.run(PRICE, 'readUncommitted', readBetweenWriteAndRollback).rows.sale, 40);
  assert.equal(Model.run(PRICE, 'readCommitted', readBetweenWriteAndRollback).rows.sale, 400);
});

/** Обе транзакции ставят свой фильм сначала на сайт, потом на экран у зала. */
const announce = (film) => [
  { op: 'write', key: 'site', value: () => film },
  { op: 'write', key: 'hall', value: () => film },
  { op: 'commit' },
];
const POSTERS = { seed: { site: 'мультфильм', hall: 'мультфильм' }, programs: [announce('комедия'), announce('хоррор')] };

test('run_Should_MixTheWritesOfTwoTransactions_Only_When_NothingIsolatesThem', () => {
  const secondOvertakesFirst = order('122121');

  assert.deepEqual(Model.run(POSTERS, 'none', secondOvertakesFirst).rows, { site: 'хоррор', hall: 'комедия' });
  assert.deepEqual(Model.run(POSTERS, 'readUncommitted', secondOvertakesFirst).rows, { site: 'хоррор', hall: 'хоррор' });
});

test('run_Should_HoldTheSecondWriterUntilTheFirstCommits_When_BothChangeTheSameRow', () => {
  const { events } = Model.run(POSTERS, 'readCommitted', order('121122'));

  assert.deepEqual(
    events.map(({ tx, type, resumed }) => `${tx + 1} ${type}${resumed ? ' после ожидания' : ''}`),
    ['1 write', '2 wait', '1 write', '1 commit', '2 write после ожидания', '2 write', '2 commit'],
  );
});

/** Из кассы в сейф переносят 1 000 ₽, а бухгалтер в это время складывает сейф и кассу. */
const CASH = {
  seed: { till: 6000, safe: 4000 },
  programs: [
    [
      { op: 'write', key: 'till', value: (seen, current) => current - 1000 },
      { op: 'write', key: 'safe', value: (seen, current) => current + 1000 },
      { op: 'commit' },
    ],
    [{ op: 'read', key: 'safe', as: 'safe' }, { op: 'read', key: 'till', as: 'till' }, { op: 'commit' }],
  ],
};
const countedTotal = (level, digits) => {
  const { safe, till } = Model.run(CASH, level, order(digits)).seen[1];
  return safe + till;
};

test('run_Should_KeepOneMomentForTheWholeTransaction_Only_When_TheLevelUsesASnapshot', () => {
  const transferCommitsBetweenTwoReads = '211122';

  assert.equal(countedTotal('readCommitted', transferCommitsBetweenTwoReads), 9000);
  assert.equal(countedTotal('snapshot', transferCommitsBetweenTwoReads), 10000);
});

test('run_Should_AbortTheLateWriterAndRepeatIt_When_TheRowChangedAfterItsSnapshot', () => {
  const { rows, events } = Model.run(STOCK, 'snapshot', order('121212'));

  assert.equal(rows.stock, 5);
  assert.deepEqual(
    events.filter(({ tx }) => tx === 1).map(({ type, attempt, value }) => [attempt, type, value]),
    [
      [1, 'read', 10],
      [1, 'wait', undefined],
      [1, 'abort', undefined],
      [2, 'read', 8],
      [2, 'write', 5],
      [2, 'commit', undefined],
    ],
  );
});

test('run_Should_LoseTheFirstWrite_When_TheSnapshotLevelDoesNotCheckForNewerVersions', () => {
  assert.equal(Model.run(STOCK, 'snapshotMysql', order('121212')).rows.stock, 7);
});

/** В зале два выхода, хотя бы один должен оставаться открытым. Каждая транзакция закрывает свой, если открыты оба. */
const closeExit = (side) => [
  { op: 'scan', where: (value, key) => key.startsWith('exit') && value === 'открыт', as: 'open' },
  { op: 'write', key: `exit-${side}`, when: (seen) => seen.open.length >= 2, value: () => 'закрыт' },
  { op: 'commit' },
];
const EXITS = { seed: { 'exit-left': 'открыт', 'exit-right': 'открыт' }, programs: [closeExit('left'), closeExit('right')] };
const lifeOf = (tx, { events }) =>
  events.filter((event) => event.tx === tx).map(({ type, reason }) => (reason === undefined ? type : `${type}: ${reason}`));

test('run_Should_CloseBothExits_When_ASnapshotHidesTheOtherDecision', () => {
  assert.deepEqual(Model.run(EXITS, 'snapshot', order('121212')).rows, { 'exit-left': 'закрыт', 'exit-right': 'закрыт' });
});

test('run_Should_AbortTheTransactionAtCommit_When_SsiSeesThatItsPremiseIsStale', () => {
  const result = Model.run(EXITS, 'ssi', order('121212'));

  assert.deepEqual(result.rows, { 'exit-left': 'закрыт', 'exit-right': 'открыт' });
  assert.deepEqual(lifeOf(1, result), ['scan', 'write', 'abort: staleRead', 'scan', 'refuse', 'commit']);
});

test('run_Should_LetAReadOnlyTransactionCommit_When_SsiSeesItsReadsOverwritten', () => {
  assert.deepEqual(lifeOf(1, Model.run(CASH, 'ssi', order('211122'))), ['read', 'read', 'commit']);
});

test('run_Should_BreakADeadlockByAbortingOneTransaction_When_BothReadBeforeWritingUnderTwoPhaseLocking', () => {
  const result = Model.run(EXITS, 'twoPhase', order('121212'));

  assert.deepEqual(result.rows, { 'exit-left': 'закрыт', 'exit-right': 'открыт' });
  assert.deepEqual(lifeOf(0, result), ['scan', 'wait', 'write', 'commit']);
  assert.deepEqual(lifeOf(1, result), ['scan', 'abort: deadlock', 'scan', 'refuse', 'commit']);
});

test('run_Should_MakeAReaderWaitForAWriter_Only_When_TheLevelTakesReadLocks', () => {
  const readAfterUncommittedWrite = { seed: { price: 400 }, programs: [[{ op: 'write', key: 'price', value: () => 500 }, { op: 'commit' }], [{ op: 'read', key: 'price', as: 'price' }, { op: 'commit' }]] };

  assert.deepEqual(lifeOf(1, Model.run(readAfterUncommittedWrite, 'twoPhase', order('1212'))), ['wait', 'read', 'commit']);
  assert.deepEqual(lifeOf(1, Model.run(readAfterUncommittedWrite, 'snapshot', order('1212'))), ['read', 'commit']);
});

test('run_Should_StartTheSecondTransactionAfterTheFirstEnds_When_TheyRunOneAtATime', () => {
  const { events } = Model.run(CASH, 'serial', order('121212'));

  assert.deepEqual(
    events.map(({ tx, type }) => `${tx + 1} ${type}`),
    ['1 write', '2 wait', '1 write', '1 commit', '2 read', '2 read', '2 commit'],
  );
});

/** Две брони зала пересекаются на час, с 19 до 20. Каждая транзакция проверяет, что её время свободно, и вставляет бронь. */
const clashes = (from, to) => (value, key) => key.startsWith('booking') && value.from < to && value.to > from;
const book = (name, from, to, { check, insert }) => [
  { op: 'scan', where: clashes(from, to), as: 'clash', ...check },
  { op: 'write', key: `booking-${name}`, when: (seen) => seen.clash.length === 0, value: () => ({ from, to }), ...insert },
  { op: 'commit' },
];
const bookings = ({ check, insert, seed }) => ({
  seed: { ...seed },
  programs: [book('club', 18, 20, { check, insert }), book('party', 19, 21, { check, insert })],
});
const booked = (story, level, digits) => Object.keys(Model.run(story, level, order(digits)).rows).filter((key) => key.startsWith('booking'));

test('run_Should_BookTheSameHourTwice_Until_TheLevelIsSerializable', () => {
  const plain = bookings({});

  assert.deepEqual(booked(plain, 'snapshot', '121212'), ['booking-club', 'booking-party']);
  assert.deepEqual(booked(plain, 'ssi', '121212'), ['booking-club']);
  assert.deepEqual(booked(plain, 'twoPhase', '121212'), ['booking-club']);
});

test('run_Should_NotStopAPhantom_When_ForUpdateFindsNoRowsToLock', () => {
  assert.deepEqual(booked(bookings({ check: { lock: 'forUpdate' } }), 'readCommitted', '121212'), ['booking-club', 'booking-party']);
});

test('run_Should_RejectTheSecondBookingForGood_When_AConstraintForbidsOverlaps', () => {
  const constrained = bookings({ insert: { unique: (mine, other) => mine.from < other.to && mine.to > other.from } });
  const result = Model.run(constrained, 'readCommitted', order('121212'));

  assert.deepEqual(Object.keys(result.rows), ['booking-club']);
  assert.deepEqual(lifeOf(1, result), ['scan', 'wait', 'reject: constraint']);
});

test('run_Should_StopAPhantomByLockingSlotRows_Only_When_TheCheckRunsOnAFreshSnapshot', () => {
  const slots = { 'slot-18': 1, 'slot-19': 1, 'slot-20': 1 };
  const lockSlotsThenCheck = (name, from, to) => {
    const [check, ...rest] = book(name, from, to, {});
    const lockSlots = { op: 'scan', where: (value, key) => key.startsWith('slot') && Number(key.slice(5)) >= from && Number(key.slice(5)) < to, as: 'slots', lock: 'forUpdate' };
    return [{ op: 'batch', steps: [lockSlots, check] }, ...rest];
  };
  const story = { seed: slots, programs: [lockSlotsThenCheck('club', 18, 20), lockSlotsThenCheck('party', 19, 21)] };

  assert.deepEqual(booked(story, 'readCommitted', '121212'), ['booking-club']);
  assert.deepEqual(booked(story, 'snapshot', '121212'), ['booking-club', 'booking-party']);
});

test('run_Should_KeepOneExitOpen_When_TheCheckLocksTheRowsItReads', () => {
  const lockWhatYouRead = EXITS.programs.map(([check, ...rest]) => [{ ...check, lock: 'forUpdate' }, ...rest]);
  const result = Model.run({ ...EXITS, programs: lockWhatYouRead }, 'readCommitted', order('121212'));

  assert.deepEqual(result.rows, { 'exit-left': 'закрыт', 'exit-right': 'открыт' });
  assert.deepEqual(lifeOf(1, result), ['wait', 'scan', 'refuse', 'commit']);
});

test('run_Should_CountBothWithdrawals_When_TheDatabaseItselfDoesTheSubtraction', () => {
  const takeAtomically = (count) => [{ op: 'write', key: 'stock', value: (seen, current) => current - count }, { op: 'commit' }];

  assert.equal(Model.run({ seed: { stock: 10 }, programs: [takeAtomically(2), takeAtomically(3)] }, 'readCommitted', order('1212')).rows.stock, 5);
});

test('run_Should_RepeatTheTransaction_When_CompareAndSetFindsAnotherValue', () => {
  const compareAndSet = STOCK.programs.map(([read, write, commit]) => [read, { ...write, expect: (seen) => seen.qty }, commit]);
  const result = Model.run({ ...STOCK, programs: compareAndSet }, 'readCommitted', order('121212'));

  assert.equal(result.rows.stock, 5);
  assert.deepEqual(lifeOf(1, result), ['read', 'wait', 'abort: valueChanged', 'read', 'write', 'commit']);
});

test('orders_Should_ListEveryWayToMixTheSteps_From_FirstThenSecond_To_SecondThenFirst', () => {
  const mixes = Model.orders(3, 3).map((mix) => mix.map((tx) => tx + 1).join(''));

  assert.equal(new Set(mixes).size, 20);
  assert.equal(mixes[0], '111222');
  assert.equal(mixes.at(-1), '222111');
});

/** Сколько порядков шагов дали каждый исход. */
const tally = (story, level, isRight) => {
  const count = { clean: 0, waited: 0, aborted: 0, broken: 0 };
  for (const { outcome } of Model.explore(story, level, isRight)) count[outcome] += 1;
  return count;
};
const allCounted = ({ rows }) => rows.stock === 5;
const sameFilm = ({ rows }) => rows.site === rows.hall;
const fullTotal = ({ seen }) => seen[1].safe + seen[1].till === 10000;
const oneExitOpen = ({ rows }) => Object.values(rows).includes('открыт');

test('explore_Should_CountHowManyOrdersBreakTheRule_And_WhatTheOthersCost', () => {
  assert.deepEqual(tally(STOCK, 'readCommitted', allCounted), { clean: 2, waited: 0, aborted: 0, broken: 18 });
  assert.deepEqual(tally(STOCK, 'snapshot', allCounted), { clean: 2, waited: 0, aborted: 18, broken: 0 });
  assert.deepEqual(tally(POSTERS, 'none', sameFilm), { clean: 14, waited: 0, aborted: 0, broken: 6 });
  assert.deepEqual(tally(POSTERS, 'readCommitted', sameFilm), { clean: 2, waited: 18, aborted: 0, broken: 0 });
  assert.deepEqual(tally(CASH, 'readCommitted', fullTotal), { clean: 17, waited: 0, aborted: 0, broken: 3 });
  assert.deepEqual(tally(CASH, 'snapshot', fullTotal), { clean: 20, waited: 0, aborted: 0, broken: 0 });
  assert.deepEqual(tally(EXITS, 'snapshot', oneExitOpen), { clean: 2, waited: 0, aborted: 0, broken: 18 });
  assert.deepEqual(tally(EXITS, 'ssi', oneExitOpen), { clean: 2, waited: 0, aborted: 18, broken: 0 });
});

test('run_Should_AttachThePictureOfTheDatabaseToEachEvent_When_AWriteIsNotCommittedYet', () => {
  const { start, events } = Model.run(STOCK, 'readCommitted', order('112122'));
  const secondReads = events[2].picture;

  assert.deepEqual(start.rows.stock, { committed: 10, pending: [] });
  assert.deepEqual(secondReads.rows.stock, { committed: 10, pending: [{ tx: 0, value: 8 }] });
  assert.deepEqual(secondReads.seen, [{ qty: 10 }, { qty: 10 }]);
  assert.deepEqual(secondReads.states, ['active', 'active']);
  assert.deepEqual(secondReads.locked, [['stock'], []]);
  assert.deepEqual(events.at(-1).picture.rows.stock, { committed: 7, pending: [] });
});

/** Касса и сейф: деньги переносили туда и обратно, один перенос прерван. Версии помечены создавшей и удалившей транзакциями. */
const HISTORY = {
  transactions: [
    { id: 12, start: 2, end: 10, state: 'committed' },
    { id: 25, start: 22, end: 46, state: 'committed' },
    { id: 28, start: 52, end: 64, state: 'aborted' },
    { id: 34, start: 70, end: 88, state: 'committed' },
  ],
  versions: [
    { value: 6000, createdBy: 12, deletedBy: 25 },
    { value: 5000, createdBy: 25, deletedBy: 34 },
    { value: 3000, createdBy: 28, deletedBy: null },
    { value: 5500, createdBy: 34, deletedBy: null },
  ],
};
const visibleAt = (moment) => Model.versionsAt(HISTORY, moment).filter(({ why }) => why === 'visible').map(({ value }) => value);

test('versionsAt_Should_ShowExactlyTheVersionCommittedByTheMomentOfTheSnapshot', () => {
  assert.deepEqual([20, 30, 50, 60, 80, 95].map(visibleAt), [[6000], [6000], [5000], [5000], [5000], [5500]]);
});

test('versionsAt_Should_SayWhyAVersionIsHidden', () => {
  assert.deepEqual(Model.versionsAt(HISTORY, 30).map(({ why }) => why), ['visible', 'notCommitted', 'notStarted', 'notStarted']);
  assert.deepEqual(Model.versionsAt(HISTORY, 60).map(({ why }) => why), ['replaced', 'visible', 'notCommitted', 'notStarted']);
  assert.deepEqual(Model.versionsAt(HISTORY, 95).map(({ why }) => why), ['replaced', 'replaced', 'aborted', 'visible']);
});

test('waitBehindReport_Should_HoldEveryPurchaseThatArrivesDuringTheReport_Only_When_ReadsTakeLocks', () => {
  const purchases = { report: { start: 1, lasts: 3 }, arrivals: [0.5, 1.5, 3.5, 4.5], lasts: 0.4 };

  assert.deepEqual(Model.waitBehindReport({ ...purchases, readsLock: true }).map(({ waited }) => waited), [0, 2.5, 0.5, 0]);
  assert.deepEqual(Model.waitBehindReport({ ...purchases, readsLock: false }).map(({ waited }) => waited), [0, 0, 0, 0]);
});

test('serialThroughput_Should_CountNetworkWaitingOnlyForInteractiveTransactions', () => {
  // Пять запросов по 0,1 мс работы базы и 0,9 мс сети: 5 мс на транзакцию против 0,5 мс.
  assert.deepEqual(Model.serialThroughput({ queries: 5, roundTripMs: 0.9, workMs: 0.1 }), { interactive: 200, procedure: 2000 });
});

test('partitionedThroughput_Should_GrowWithCores_Until_TransactionsTouchEveryPartition', () => {
  const perCore = { singleMs: 0.5, crossMs: 1 };

  assert.equal(Model.partitionedThroughput({ ...perCore, cores: 8, crossShare: 0 }), 16000);
  assert.equal(Model.partitionedThroughput({ ...perCore, cores: 1, crossShare: 1 }), 1000);
  assert.equal(Model.partitionedThroughput({ ...perCore, cores: 8, crossShare: 1 }), 1000);
});

test('conflictChance_Should_GrowWithTheNumberOfRivals_And_FallWithTheNumberOfRows', () => {
  // Одна прочитанная строка из двух и один соперник, который меняет случайную строку: шанс ровно половина.
  assert.equal(Model.conflictChance({ rowsRead: 1, rivals: 1, rows: 2 }), 0.5);
  assert.equal(Model.conflictChance({ rowsRead: 1, rivals: 2, rows: 2 }), 0.75);
  assert.equal(Model.conflictChance({ rowsRead: 5, rivals: 0, rows: 100 }), 0);
});

test('run_Should_LockTheNewestRow_When_TheMysqlSnapshotIsOlderThanIt', () => {
  const lockOnRead = STOCK.programs.map(([read, ...rest]) => [{ ...read, lock: 'forUpdate' }, ...rest]);

  assert.equal(Model.run({ ...STOCK, programs: lockOnRead }, 'snapshotMysql', order('121212')).rows.stock, 5);
});

test('run_Should_MarkTheRowsATransactionHasRead_And_ShowWhenTheyGoStale', () => {
  const marksAfterFirstCommits = (level) => Model.run(EXITS, level, order('112122')).events.find(({ type }) => type === 'commit').picture.marks;

  assert.deepEqual(marksAfterFirstCommits('ssi'), [[], [{ key: 'exit-left', isStale: true }, { key: 'exit-right', isStale: false }]]);
  assert.deepEqual(marksAfterFirstCommits('snapshot'), [[], []]);
});

/**
 * Что физически лежит в таблице после события: значение, номер создавшей транзакции, номер заменившей или запёршей, кто видит версию.
 * Ожидания ниже сняты с живого PostgreSQL 18.6 через pageinspect; номера транзакций перенумерованы: исходные данные создала 100.
 */
const heapAfter = ({ events }, index) =>
  events.at(index).picture.heap.map(({ value, xmin, state, xmax, xmaxKind, seenBy }) => {
    const mark = xmax === null ? '—' : `${xmax}${xmaxKind === 'locked' ? ' замок' : ''}`;
    return `${value}: ${xmin} ${state} → ${mark}, видят: ${seenBy.map((tx) => `T${tx + 1}`).join(' ') || 'никто'}`;
  });
const sessionsAfter = ({ events }, index) => events.at(index).picture.sessions;

test('heap_Should_KeepTheOldVersionAndPutTheWritersNumberIntoIt_When_ARowIsUpdated', () => {
  const result = Model.run(STOCK, 'readCommitted', order('121212'));

  assert.deepEqual(heapAfter(result, 2), ['10: 100 committed → 101, видят: T2', '8: 101 running → —, видят: T1']);
  assert.deepEqual(heapAfter(result, -1), ['10: 100 committed → 101, видят: никто', '8: 101 committed → 102, видят: никто', '7: 102 committed → —, видят: никто']);
});

test('heap_Should_ShowThatAWriterWaitsForTheNumberFoundInTheRow', () => {
  const result = Model.run(STOCK, 'readCommitted', order('121212'));

  assert.deepEqual(sessionsAfter(result, 3).map(({ xid, waitsForXid }) => ({ xid, waitsForXid })), [
    { xid: 101, waitsForXid: null },
    { xid: 102, waitsForXid: 101 },
  ]);
  assert.deepEqual(sessionsAfter(result, 0).map(({ xid }) => xid), [null, null]);
});

test('heap_Should_MarkTheRowWithoutANewVersion_When_ItIsOnlyLocked', () => {
  const lockOnRead = STOCK.programs.map(([read, ...rest]) => [{ ...read, lock: 'forUpdate' }, ...rest]);
  const result = Model.run({ ...STOCK, programs: lockOnRead }, 'readCommitted', order('121212'));

  assert.deepEqual(heapAfter(result, 0), ['10: 100 committed → 101 замок, видят: T1 T2']);
  assert.deepEqual(sessionsAfter(result, 1).map(({ xid, waitsForXid }) => ({ xid, waitsForXid })), [
    { xid: 101, waitsForXid: null },
    { xid: null, waitsForXid: 101 },
  ]);
  assert.deepEqual(heapAfter(result, -1), ['10: 100 committed → 101, видят: никто', '8: 101 committed → 102, видят: никто', '5: 102 committed → —, видят: никто']);
});

test('heap_Should_LeaveTheAbortedVersionAsGarbage_When_ATransactionRollsBack', () => {
  const result = Model.run(PRICE, 'readCommitted', order('11222'));

  assert.deepEqual(heapAfter(result, 1), ['400: 100 committed → 101, видят: T2', '40: 101 aborted → —, видят: никто']);
});

test('heap_Should_GiveARepeatedTransactionANewNumber_When_TheDatabaseAbortedIt', () => {
  const result = Model.run(STOCK, 'snapshot', order('121212'));

  assert.deepEqual(heapAfter(result, -1), ['10: 100 committed → 101, видят: никто', '8: 101 committed → 103, видят: никто', '5: 103 committed → —, видят: никто']);
});

test('sessions_Should_TakeANewSnapshotForEachStatement_Only_When_TheLevelIsReadCommitted', () => {
  const snapshotsOfReader = (level) => {
    const result = Model.run(CASH, level, order('211122'));
    return [0, 3].map((index) => sessionsAfter(result, index)[1].snapshot);
  };

  assert.deepEqual(snapshotsOfReader('readCommitted'), ['101:101:', '102:102:']);
  assert.deepEqual(snapshotsOfReader('snapshot'), ['101:101:', '101:101:']);
});

test('heap_Should_ShowTheNewestCommittedVersionToATransactionThatHasNotStartedYet', () => {
  const result = Model.run(STOCK, 'snapshot', order('111222'));

  assert.deepEqual(heapAfter(result, 2), ['10: 100 committed → 101, видят: никто', '8: 101 committed → —, видят: T2']);
});

test('sessions_Should_LeaveTheOwnNumberOutOfTheListOfRunningTransactions', () => {
  const bothWrote = Model.run(EXITS, 'readCommitted', order('112221'));

  assert.equal(sessionsAfter(bothWrote, 4)[0].snapshot, '101:103:');
});

test('heap_Should_LockRowsOneByOne_And_WaitOnTheFirstOneThatIsTaken', () => {
  const lockHours = (from, to) => [{ op: 'scan', where: (value) => value >= from && value < to, as: 'hours', lock: 'forUpdate' }, { op: 'commit' }];
  const result = Model.run({ seed: { 'slot-18': 18, 'slot-19': 19, 'slot-20': 20 }, programs: [lockHours(18, 20), lockHours(19, 21)] }, 'readCommitted', order('2112'));

  assert.deepEqual(heapAfter(result, 1), ['18: 100 committed → 102 замок, видят: T1 T2', '19: 100 committed → 101 замок, видят: T1 T2', '20: 100 committed → 101 замок, видят: T1 T2']);
  assert.equal(sessionsAfter(result, 1)[0].waitsForXid, 101);
});

test('heap_Should_KeepTheLockOnARowThatNoLongerFits_When_TheWaitIsOver', () => {
  const lockWhatYouRead = EXITS.programs.map(([check, ...rest]) => [{ ...check, lock: 'forUpdate' }, ...rest]);
  const result = Model.run({ ...EXITS, programs: lockWhatYouRead }, 'readCommitted', order('121122'));
  const wokenUp = result.events.findIndex(({ resumed }) => resumed);

  assert.equal(result.seen[1].open.length, 1);
  assert.deepEqual(heapAfter(result, wokenUp), ['открыт: 100 committed → 101, видят: никто', 'открыт: 100 committed → 102 замок, видят: T2', 'закрыт: 101 committed → 102 замок, видят: T2']);
});

test('heap_Should_HoldTheRowThatStillWaitsForTheConstraintCheck', () => {
  const constrained = bookings({ insert: { unique: (mine, other) => mine.from < other.to && mine.to > other.from } });
  const result = Model.run(constrained, 'readCommitted', order('121212'));
  const states = (index) => result.events.at(index).picture.heap.map(({ key, state }) => `${key} ${state}`);

  assert.equal(result.events[3].type, 'wait');
  assert.deepEqual(states(3), ['booking-club running', 'booking-party running']);
  assert.deepEqual(states(-1), ['booking-club committed', 'booking-party aborted']);
});

test('sessions_Should_NameTheTransactionThatIsWaitedFor_Even_When_ItHasWrittenNothing', () => {
  const result = Model.run(EXITS, 'twoPhase', order('121'));

  assert.equal(result.events.at(-1).type, 'wait');
  assert.deepEqual(sessionsAfter(result, -1).map(({ waitsFor }) => waitsFor), [1, null]);
  assert.deepEqual(Model.run(STOCK, 'readCommitted', order('112')).events.at(-1).picture.heap.map(({ xminOwner, xmaxOwner }) => [xminOwner, xmaxOwner]), [[null, 0], [0, null]]);
});

test('run_Should_ReportNoLockedRows_When_TheLevelTakesNoLocks', () => {
  const lockedAfterFirstWrite = (level) => Model.run(POSTERS, level, order('1')).events[0].picture.locked;

  assert.deepEqual(lockedAfterFirstWrite('none'), [[], []]);
  assert.deepEqual(lockedAfterFirstWrite('readUncommitted'), [['site'], []]);
});
