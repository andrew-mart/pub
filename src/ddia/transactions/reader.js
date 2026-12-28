/**
 * Откуда SELECT знает, кто закончил. База маленькая: счётчик номеров, список работающих транзакций, журнал статусов
 * и версии одной цены. Состояние всегда выводится из событий, поэтому схема и плёнка не могут разойтись.
 */
const Reader = (() => {
  /** Цен ещё нет, никто не работает. Первый номер, который выдаст счётчик, — 100. */
  const EMPTY = { next: 100, running: [], waiting: null, log: {}, versions: [] };

  /** Новая версия ложится рядом с прежней живой ценой, а в той отмечают, кто её заменил. Мусор прерванных никто не заменяет. */
  function lay(world, { xid, value }) {
    const live = world.versions.findLastIndex(({ createdBy }) => world.log[createdBy] === 'committed');
    return { ...world, versions: [...world.versions.map((version, index) => (index === live ? { ...version, replacedBy: xid } : version)), { value, createdBy: xid, replacedBy: null }] };
  }

  /** Закончить — значит переехать из списка работающих в журнал. Сами цены никто не трогает, а тот, кто ждал замок, сразу пишет. */
  const finishAs = (status) => (world) => {
    const [xid, ...others] = world.running;
    const finished = { ...world, running: others, waiting: null, log: { ...world.log, [xid]: status } };
    return world.waiting === null ? finished : lay(finished, world.waiting);
  };

  /** Транзакция получает номер, когда берётся что-то менять. Если строку уже меняет другая, писать придётся после неё. */
  function write(world, { value }) {
    const change = { xid: world.next, value };
    const numbered = { ...world, next: change.xid + 1, running: [...world.running, change.xid] };
    return world.running.length === 0 ? lay(numbered, change) : { ...numbered, waiting: change };
  }
  const commit = finishAs('committed');

  const APPLY = {
    write,
    commit,
    rollback: finishAs('aborted'),
    /** Одиночная команда: записала и тут же зафиксировалась. */
    set: (world, change) => commit(write(world, change)),
    /** Список работающих жил в памяти и пропал вместе с ней. Журнал и таблица лежат на диске. */
    crash: (world) => ({ ...world, running: [] }),
    /** SELECT начинает со снимка: кто сейчас работает и какой номер следующий. Дальше он верит только снимку. */
    select: (world) => ({ ...world, snapshot: { running: world.running, next: world.next } }),
    /** Долгий SELECT дошёл до нашей цены. В базе от этого ничего не меняется. */
    look: (world) => world,
  };

  const replay = (events) => events.reduce((world, event) => APPLY[event.does](world, event), EMPTY);

  /** Судьба транзакции глазами SELECT. Снимок спрашивают первым, журнал — только о тех, кого на снимке нет. */
  function fateOf(xid, { snapshot, log }) {
    if (xid >= snapshot.next) return 'later';
    if (snapshot.running.includes(xid)) return 'running';
    return log[xid] ?? 'lost';
  }

  /** Кто заменил цену, важно, только если сама она настоящая. */
  function judge({ createdBy, replacedBy }, state) {
    const learn = (xid) => ({ xid, fate: fateOf(xid, state) });
    const creator = learn(createdBy);
    if (creator.fate === 'running' || creator.fate === 'later') return { creator, replacer: null, why: 'early' };
    if (creator.fate !== 'committed') return { creator, replacer: null, why: 'garbage' };
    const replacer = replacedBy === null ? null : learn(replacedBy);
    return { creator, replacer, why: replacer?.fate === 'committed' ? 'replaced' : 'visible' };
  }

  /** Что SELECT решил о каждой цене. */
  const read = ({ snapshot, log, versions }) => versions.map((version) => judge(version, { snapshot, log }));

  /** Плёнка времени: какие кадры заняла каждая транзакция и каждый SELECT. Кадр — одно событие, счёт с единицы. */
  function film(events) {
    const worlds = events.map((_, index) => replay(events.slice(0, index + 1)));
    const issued = Array.from({ length: replay(events).next - EMPTY.next }, (_, index) => EMPTY.next + index);
    const runs = issued.map((xid) => {
      const from = worlds.findIndex(({ next }) => next > xid);
      const to = worlds.findIndex(({ running }, index) => index >= from && !running.includes(xid));
      return to === -1 ? { xid, from: from + 1, to: events.length, end: null } : { xid, from: from + 1, to: to + 1, end: worlds[to].log[xid] ?? 'lost' };
    });
    const selects = events.flatMap(({ does }, index) => {
      if (does !== 'select') return [];
      const reached = events.findIndex((event, position) => position > index && event.does === 'look');
      return [{ from: index + 1, to: (reached === -1 ? index : reached) + 1 }];
    });
    return { runs, selects };
  }

  /* ---------- Раунды: за SELECT отвечает читатель ---------- */

  /** Цену меняли двое по очереди. Каждый мог закончить до снимка, работать в его момент или начать уже после него. */
  const pair = (firsts, seconds, line) => firsts.flatMap((first) => seconds.map((second) => line(first, second).trim().replace(/ +/g, ' ')));
  const [BEFORE, MEANWHILE] = [['commit', 'rollback', 'crash'], ['commit', 'rollback', '']];
  const SITUATIONS = [
    ...pair(BEFORE, BEFORE, (first, second) => `set write ${first} write ${second} select`),
    ...pair(BEFORE, MEANWHILE, (first, second) => `set write ${first} write select ${second} look`),
    ...pair(BEFORE, MEANWHILE, (first, second) => `set write ${first} select write ${second} look`),
    ...pair(['commit', 'rollback'], MEANWHILE, (first, second) => `set write write select ${first} ${second} look`),
    ...pair(['commit', 'rollback'], MEANWHILE, (first, second) => `set write select ${first} write ${second} look`),
  ];
  /** С чего начинать: простой случай и по одному на каждую ловушку. */
  const LESSONS = ['set write commit write select look', 'set write commit write select commit look', 'set write rollback write commit select', 'set write select commit write commit look'];
  const PRICES = [250, 300, 350, 400, 450, 500];

  const shuffle = (cards, random) => cards.map((card) => ({ card, turn: random() })).sort((a, b) => a.turn - b.turn).map(({ card }) => card);

  /** Раздаёт цены по порядку: первая досталась заводящей транзакции, остальные тем, кто менял. */
  function withPrices(situation, prices) {
    const left = [...prices];
    return situation.split(' ').map((does) => (does === 'set' || does === 'write' ? { does, value: left.shift() } : { does }));
  }

  /** Сначала четыре урока, потом остальные случаи вперемешку. Колода кончилась — тасуем все заново. */
  function* rounds(random) {
    for (const lesson of LESSONS) yield withPrices(lesson, [400, 350, 300]);
    let deck = SITUATIONS.filter((situation) => !LESSONS.includes(situation));
    while (true) {
      for (const situation of shuffle(deck, random)) yield withPrices(situation, shuffle(PRICES, random));
      deck = SITUATIONS;
    }
  }

  /* ---------- История по шагам: одно нажатие — одно событие ---------- */

  const MORNING = [{ time: '10:00', does: 'write', value: 400 }, { time: '10:01', does: 'commit' }];
  const MISTAKE = [...MORNING, { time: '12:00', does: 'write', value: 40 }];
  const QUESTION = [...MISTAKE, { time: '12:01', does: 'select' }];

  /** hasShot — снимок уже сделан, checked — сколько цен SELECT успел проверить, next — что произойдёт по нажатию. */
  const STORY = [
    {
      events: [], hasShot: false, checked: 0,
      title: 'Начнём с пустой базы',
      text: 'Цен ещё нет, и никто не работает. Транзакции будут получать номера по порядку, первой достанется 100.',
      next: 'Завести цену 400 ₽',
    },
    {
      events: MORNING.slice(0, 1), hasShot: false, checked: 0,
      title: 'Администратор завёл цену 400 ₽',
      text: 'Его транзакция получила номер 100. Этот номер теперь в списке работающих, и им же подписана цена: «создала 100».',
      next: 'COMMIT',
    },
    {
      events: MORNING, hasShot: false, checked: 0,
      title: 'COMMIT',
      text: 'База записала в журнал, что 100 зафиксирована, и убрала её из работающих. На цене ничего не изменилось: там по-прежнему только номер.',
      next: 'Поменять цену на 40 ₽',
    },
    {
      events: MISTAKE, hasShot: false, checked: 0,
      title: 'Администратор ошибся и поставил 40 ₽',
      text: 'Это уже другая транзакция, её номер 101. Старую цену база не стирает: кладёт рядом новую, а на старой пишет, кто её заменил. COMMIT ещё не было.',
      next: 'Спросить цену на кассе',
    },
    {
      events: QUESTION, hasShot: false, checked: 0,
      title: 'Касса спрашивает цену',
      text: 'Она ничего не меняет, поэтому номера не получает. Перед ней две цены, и на них не написано, закончила ли 101. Посмотрим, как SELECT это выяснит.',
      next: 'Сделать снимок',
    },
    {
      events: QUESTION, hasShot: true, checked: 0,
      title: 'Сначала SELECT делает снимок',
      text: 'Он запоминает, кто сейчас работает: 101, и какой номер следующий: 102. До конца запроса он верит этому снимку, даже если в базе что-то изменится.',
      next: 'Проверить цену 400 ₽',
    },
    {
      events: QUESTION, hasShot: true, checked: 1,
      title: 'Цена 400 ₽ подходит',
      text: 'Создала её 100. На снимке её нет, в журнале она зафиксирована: цена настоящая. Заменила её 101, но та на снимке, то есть ещё работает. Замена не считается.',
      next: 'Проверить цену 40 ₽',
    },
    {
      events: QUESTION, hasShot: true, checked: 2,
      title: 'Цену 40 ₽ показывать рано',
      text: 'Её создала 101, а она на снимке. Дальше можно не проверять. Касса получает 400 ₽ и никого не ждёт.',
      next: 'Что будет с 101?',
    },
  ];

  /** Чем могла закончить 101. Последние две — ловушки: база меняется, пока SELECT ещё читает. */
  const ENDINGS = [
    {
      id: 'commit', name: 'COMMIT',
      events: [...QUESTION, { time: '12:02', does: 'commit' }, { time: '12:03', does: 'select' }],
      title: 'COMMIT, и касса спрашивает снова',
      question: 'В журнале появилась запись: 101 зафиксирована. Касса сделала новый снимок, на нём никто не работает. Какую цену она увидит?',
      lesson: '101 на снимке нет, а в журнале она зафиксирована. Значит, 40 ₽ — настоящая цена, и 400 ₽ она заменила. Что это ошибка администратора, база не знает.',
    },
    {
      id: 'rollback', name: 'ROLLBACK',
      events: [...QUESTION, { time: '12:02', does: 'rollback' }, { time: '12:03', does: 'select' }],
      title: 'ROLLBACK, и касса спрашивает снова',
      question: 'В журнале появилась запись: 101 прервана. Обе цены так и лежат в таблице. Касса сделала новый снимок. Какую цену она увидит?',
      lesson: '101 прервана: её цена — мусор, а замена не считается. Сами цены ROLLBACK не трогал, поэтому он мгновенный, сколько бы строк ни изменили.',
    },
    {
      id: 'crash', name: 'Сервер упал',
      events: [...QUESTION, { time: '12:02', does: 'crash' }, { time: '12:03', does: 'select' }],
      title: 'Сервер упал и поднялся, касса спрашивает снова',
      question: 'Список работающих был в памяти и пропал. Журнал и цены лежат на диске и уцелели, но о 101 в журнале ни слова. Какую цену увидит касса?',
      lesson: '101 не работает и не зафиксирована. Значит, COMMIT не случился, и SELECT считает её прерванной. Чистить таблицу после сбоя не понадобилось.',
    },
    {
      id: 'during', name: 'COMMIT, пока касса читает',
      events: [...QUESTION, { time: '12:02', does: 'commit' }, { time: '12:03', does: 'look' }],
      title: 'COMMIT случился, пока касса читала',
      question: 'Снимок касса сделала в 12:01, но таблица большая, и до нашей цены она дошла только сейчас. В журнале 101 уже зафиксирована. Какую цену увидит касса?',
      lesson: 'SELECT верит снимку, а на нём 101 ещё работает. Иначе начало таблицы он показал бы старым, а конец новым.',
    },
    {
      id: 'later', name: 'Ещё одна правка, пока касса читает',
      events: [...QUESTION, { time: '12:02', does: 'commit' }, { time: '12:03', does: 'set', value: 450 }, { time: '12:04', does: 'look' }],
      title: 'Цену исправили, пока касса читала',
      question: '101 зафиксирована. За ней пришла 102, поставила 450 ₽ и тоже зафиксировалась. На снимке её нет. Какую цену увидит касса?',
      lesson: 'На снимке записано, что следующий номер — 102. Значит, в тот момент она ещё не началась, и её цена не считается. А 101 тогда ещё работала.',
    },
  ];

  /** Почему следующая транзакция не отменила верную цену. */
  function spared({ xid, fate }, { log }) {
    switch (fate) {
      case 'running':
        return log[xid] === undefined ? `Её меняет ${xid}, но та на снимке ещё работает, и замены пока нет.` : `${xid} в журнале уже ${log[xid] === 'committed' ? 'зафиксирована' : 'прервана'}, но верят снимку: на нём она ещё работает.`;
      case 'later':
        return `${xid} началась уже после снимка: на нём этот номер ещё только следующий.`;
      case 'aborted':
        return `${xid} прервана, и её замена не считается.`;
      default:
        return `${xid} пропала при сбое: на снимке её нет, и о ${xid} в журнале ни слова.`;
    }
  }

  /** Объяснение верного ответа в раунде: кто поставил эту цену и что с тем, кто её менял. */
  function explain(events) {
    const { snapshot, log, versions } = replay(events);
    const verdicts = read({ snapshot, log, versions });
    const right = verdicts.findIndex(({ why }) => why === 'visible');
    const { creator, replacer } = verdicts[right];
    const origin = `${versions[right].value} ₽ поставила ${creator.xid}: на снимке её нет, в журнале она зафиксирована.`;
    return `${origin} ${replacer === null ? 'Её никто не заменил.' : spared(replacer, { log })}`;
  }

  return { replay, read, film, rounds, explain, STORY, ENDINGS };
})();
