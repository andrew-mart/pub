/**
 * Рассказ о двухфазной блокировке на одной строке: 10 пар очков и две кассы. Что происходит с замками, считает
 * модель базы. Здесь только сюжеты, слова к шагам и вопросы читателю.
 */
const Locks = (() => {
  const KEY = 'stock';
  const { seed, variants } = Stories.stock;
  const [first, second] = variants.naive.programs;
  /** Прочитала и закончила: ничего не выдаёт. */
  const onlyLooks = [second[0], second.at(-1)];

  /** Кто за кем ходит в каждом сюжете: цифра — номер кассы. early — замок на чтение снимают сразу, как SQL Server на Read committed. */
  const PLOTS = {
    both: { level: 'twoPhase', programs: [first, second], order: '121212' },
    late: { level: 'twoPhase', programs: [first, second], order: '112122' },
    early: { level: 'readCommitted', programs: [first, second], order: '121212' },
    report: { level: 'twoPhase', programs: [first, onlyLooks], order: '12121' },
  };

  function eventsOf(plot) {
    const { level, programs, order } = PLOTS[plot];
    return Model.run({ seed, programs }, level, [...order].map((digit) => Number(digit) - 1));
  }
  const eventsIn = (plot) => eventsOf(plot).events.length;

  /**
   * Касса в этот момент: что она знает, какой замок держит и какой просит. tied — шаг, на котором она упрётся
   * в чужой замок: тупик уже есть, но база его ещё не заметила.
   */
  function desk({ tx, program, picture, past, tied }) {
    const latest = past.findLast((event) => event.tx === tx);
    if (latest === undefined) return { state: 'idle', holds: null, asks: null, knows: null, wants: null, wrote: null };
    const isWaiting = picture.states[tx] === 'waiting' || tied?.tx === tx;
    const isAborted = picture.states[tx] === 'aborted';
    const pending = !isWaiting ? null : program[tied?.tx === tx ? tied.step : latest.step];
    const isWriting = picture.locked[tx].includes(KEY);
    const isReading = picture.marks[tx].some(({ key }) => key === KEY);
    const written = past.findLast((event) => event.tx === tx && event.type === 'write' && event.attempt === latest.attempt);
    return {
      state: isWaiting ? 'waiting' : picture.states[tx],
      holds: isWriting ? 'write' : isReading ? 'read' : null,
      asks: pending === null ? null : pending.op,
      /** Прерванная начнёт с чистого листа: прочитанное раньше ей больше не пригодится. */
      knows: isAborted ? null : (picture.seen[tx].qty ?? null),
      wants: pending?.op === 'write' ? pending.value(picture.seen[tx]) : null,
      wrote: written?.value ?? null,
    };
  }

  /** Что видно после первых shown событий: строка, а рядом с ней обе кассы и их замки. */
  function scene({ plot, shown, isTie = false }) {
    const { start, events } = eventsOf(plot);
    const past = events.slice(0, shown);
    const picture = past.at(-1)?.picture ?? start;
    const { committed, pending } = picture.rows[KEY];
    const tied = isTie ? events[shown] : undefined;
    return {
      row: { value: committed, draft: pending.at(-1)?.value ?? null },
      desks: PLOTS[plot].programs.map((program, tx) => desk({ tx, program, picture, past, tied })),
    };
  }

  /** Подряд идущие кадры с одним и тем же значением складывает в одну полосу. Кадры считаются с единицы. */
  function stretches(values) {
    return values.reduce((found, value, index) => {
      const latest = found.at(-1);
      if (latest?.value === value) return [...found.slice(0, -1), { ...latest, to: index + 1 }];
      return [...found, { value, from: index + 1, to: index + 1 }];
    }, []);
  }

  /** Плёнка: кадр — одно событие. У каждой кассы своя дорожка, на ней действия, а под ними полосы замков. */
  function film({ plot, shown, isTie = false }) {
    const frames = Array.from({ length: shown }, (_, index) => ({ event: eventsOf(plot).events[index], desks: scene({ plot, shown: index + 1 }).desks }));
    if (isTie) frames.push({ event: { ...eventsOf(plot).events[shown], type: 'wait' }, desks: scene({ plot, shown, isTie }).desks });
    return PLOTS[plot].programs.map((_, tx) => {
      const waits = stretches(frames.map(({ desks }) => desks[tx].state === 'waiting')).filter(({ value }) => value);
      const takes = frames.flatMap(({ event, desks }, index) => {
        if (event.tx !== tx) return [];
        const from = index + 1;
        if (event.type === 'wait') return [{ kind: 'wait', value: desks[tx].wants, from, to: waits.find((wait) => wait.from === from).to }];
        return [{ kind: event.type, value: event.value ?? null, from, to: from }];
      });
      const bars = stretches(frames.map(({ desks }) => desks[tx].holds)).filter(({ value }) => value !== null).map(({ value, from, to }) => ({ mode: value, from, to }));
      return { takes, bars };
    });
  }

  /** Две фазы первой кассы: сначала она замки только берёт, потом разом снимает. Без долгих замков на чтение фаз нет. */
  function phases(view) {
    const [{ bars, takes }] = film(view);
    if (PLOTS[view.plot].level !== 'twoPhase' || bars.length === 0) return null;
    return { takes: { from: bars[0].from, to: bars.at(-1).to }, releases: takes.find(({ kind }) => kind === 'commit')?.from ?? null };
  }

  /* ---------- Рассказ: одно нажатие — одно событие ---------- */

  const both = (shown, { isTie = false } = {}) => ({ plot: 'both', shown, isTie });

  /** next — что случится по нажатию, by — чья это кнопка. */
  const STORY = [
    {
      view: both(0), title: 'Десять пар и две кассы',
      text: 'Касса 1 должна выдать 2 пары, касса 2 — 3. На 2PL каждая строка под охраной: прежде чем прочитать её или изменить, повесь на неё свой замок.',
      next: 'Касса 1 читает остаток', by: 'one',
    },
    {
      view: both(1), title: 'Касса 1 прочитала 10',
      text: 'И повесила на строку замок на чтение. Он значит: я решаю по этому числу, не меняйте его, пока я не закончу.',
      next: 'Касса 2 читает остаток', by: 'two',
    },
    {
      view: both(2), title: 'Касса 2 тоже прочитала 10',
      text: 'Читать вместе можно: замки на чтение друг другу не мешают. Теперь их два, и обе кассы рассчитывают на число 10.',
      next: 'Касса 1 записывает 8', by: 'one',
    },
    {
      view: both(3), title: 'Касса 1 ждёт',
      text: 'Чтобы изменить строку, нужен замок на запись. Его дают, только когда чужих замков на строке нет, а там висит замок кассы 2. В первой схеме страницы касса 1 записала бы 8 сразу.',
      next: 'Касса 2 записывает 7', by: 'two',
    },
    {
      view: both(3, { isTie: true }), title: 'Тупик',
      text: 'Кассе 2 тоже нужен замок на запись, а ей мешает замок кассы 1. Каждая ждёт, пока закончит другая, и сами они не разойдутся. Это взаимная блокировка.',
      next: 'Что сделает база?', by: 'two',
    },
    {
      view: both(4), title: 'База прервала кассу 2',
      text: 'База следит, кто кого ждёт, и заметила кольцо. Одной пришлось уступить: касса 2 откатилась, и её замок пропал. В строке по-прежнему 10.',
      next: 'Касса 1 идёт дальше', by: 'one',
    },
    {
      view: both(5), title: 'Касса 1 записала 8',
      text: 'Чужих замков не осталось, и свой замок на чтение она сменила на замок на запись. Пока он висит, эту строку никому нельзя даже прочитать.',
      next: 'COMMIT', by: 'one',
    },
    {
      view: both(6), title: 'COMMIT снял замок',
      text: 'До сих пор касса 1 замки только брала, а отпустила в самом конце. Будь их сто, она сняла бы все сразу. Это и есть две фазы, от них название.',
      next: 'Касса 2 начинает заново', by: 'two',
    },
    {
      view: both(9), title: 'Касса 2 справилась со второй попытки',
      text: 'Приложение запустило её снова. Теперь она прочитала 8, записала 5 и закончила. Ни одна выдача не потерялась.',
      next: 'А что, если…', by: 'two',
    },
  ];

  /** asked — сцена в момент вопроса, answered — чем всё кончилось. */
  const CASES = [
    {
      id: 'late', name: 'Касса 2 пришла позже',
      asked: { plot: 'late', shown: 2 }, answered: { plot: 'late', shown: 7 },
      title: 'Касса 1 записала 8, но ещё не закончила',
      question: 'На строке её замок на запись. Касса 2 хочет прочитать остаток. Что она получит?',
      options: ['Сразу 10', 'Сразу 8', 'Подождёт и получит 8'], right: 2,
      lesson: 'Замок на запись не пускает даже читать. Касса 2 дождалась COMMIT, увидела 8 и записала 5. Тупика не было, только очередь.',
    },
    {
      id: 'early', name: 'Снимать замок сразу после чтения',
      asked: { plot: 'early', shown: 2 }, answered: { plot: 'early', shown: 7 },
      title: 'Обе прочитали 10, и замков на строке уже нет',
      question: 'Касса 1 запишет 8, касса 2 запишет 7. Сколько пар останется в базе?',
      options: ['8', '7', '5'], right: 1,
      lesson: 'Осталось 7 вместо 5: выдача кассы 1 стёрта. Число 10 устарело, а кассу 2 никто не остановил. Поэтому замки и держат до конца. Сразу после чтения их снимает, например, SQL Server на Read committed.',
    },
    {
      id: 'report', name: 'Касса 2 только смотрит',
      asked: { plot: 'report', shown: 2 }, answered: { plot: 'report', shown: 6 },
      title: 'Касса 2 прочитала 10 для отчёта и не спешит',
      question: 'Выдавать она ничего не будет. Касса 1 хочет записать 8. Что с ней станет?',
      options: ['Запишет сразу', 'Подождёт конца отчёта', 'База её прервёт'], right: 1,
      lesson: 'Замок на чтение держит писателей до конца отчёта, даже если тот идёт час. На снимках читатели никому не мешают, а здесь мешают. За это 2PL и не любят.',
    },
  ];

  return { STORY, CASES, eventsIn, scene, film, phases };
})();
