/** Шесть историй из одного кинотеатра. Шаг хранит и действие для модели, и тексты: sql — команда, say — что произошло. */
const Stories = (() => {
  const COMMIT = { op: 'commit', sql: () => 'COMMIT', say: () => 'фиксирует изменения' };
  const rub = (amount) => `${amount.toLocaleString('ru-RU')} ₽`;

  /** Пользователь ставит один и тот же фильм в двух местах. */
  const announce = (film) => [
    { op: 'write', key: 'site', value: () => film, sql: () => `UPDATE site\nSET film = '${film}'`, say: () => `ставит на сайт: ${film}` },
    { op: 'write', key: 'hall', value: () => film, sql: () => `UPDATE hall\nSET film = '${film}'`, say: () => `ставит на экран у зала: ${film}` },
    COMMIT,
  ];

  /** Кассир выдаёт очки: четыре способа записать новый остаток. */
  const readStock = { op: 'read', key: 'stock', as: 'qty', sql: () => 'SELECT qty\nFROM stock', say: (seen) => `видит на складе ${seen.qty}` };
  const writeStock = (count) => ({
    op: 'write',
    key: 'stock',
    value: (seen) => seen.qty - count,
    sql: (seen) => `UPDATE stock\nSET qty = ${seen.qty - count}`,
    say: (seen) => `записывает ${seen.qty - count}: это прочитанные ${seen.qty} минус ${count}`,
  });
  const takeGlasses = {
    naive: (count) => [readStock, writeStock(count), COMMIT],
    atomic: (count) => [
      {
        op: 'write',
        key: 'stock',
        value: (seen, current) => current - count,
        sql: () => `UPDATE stock\nSET qty = qty - ${count}`,
        say: (seen, value) => `просит базу вычесть ${count}, получается ${value}`,
      },
      COMMIT,
    ],
    forUpdate: (count) => [
      { ...readStock, lock: 'forUpdate', sql: () => 'SELECT qty\nFROM stock\nFOR UPDATE', say: (seen) => `видит на складе ${seen.qty} и запирает строку` },
      writeStock(count),
      COMMIT,
    ],
    compareAndSet: (count) => [
      readStock,
      { ...writeStock(count), expect: (seen) => seen.qty, sql: (seen) => `UPDATE stock\nSET qty = ${seen.qty - count}\nWHERE qty = ${seen.qty}` },
      COMMIT,
    ],
  };

  /** Сотрудник закрывает свой выход, если открыты оба. */
  const sideName = { left: 'левый', right: 'правый' };
  const closeExit = (side, { lock }) => [
    {
      op: 'scan',
      where: (value, key) => key.startsWith('exit') && value === 'открыт',
      as: 'open',
      ...(lock ? { lock: 'forUpdate' } : {}),
      sql: () => (lock ? 'SELECT * FROM exits\nWHERE is_open\nFOR UPDATE' : 'SELECT count(*)\nFROM exits\nWHERE is_open'),
      say: (seen) => `видит открытых выходов: ${seen.open.length}`,
      brief: (rows) => String(rows.length),
    },
    {
      op: 'write',
      key: `exit-${side}`,
      when: (seen) => seen.open.length >= 2,
      value: () => 'закрыт',
      sql: () => `UPDATE exits\nSET is_open = false\nWHERE side = '${side}'`,
      say: () => `закрывает ${sideName[side]} выход`,
      refusal: 'не закрывает свой выход: открыт только один',
    },
    COMMIT,
  ];

  /** Зал бронируют, если на это время нет другой брони. */
  const overlap = (mine, other) => mine.from < other.to && mine.to > other.from;
  const findClash = (time, { lock }) => ({
    op: 'scan',
    where: (value, key) => key.startsWith('booking') && overlap(time, value),
    as: 'clash',
    ...(lock ? { lock: 'forUpdate' } : {}),
    sql: () => `SELECT ${lock ? '*' : 'count(*)'}\nFROM bookings\nWHERE start < ${time.to}\nAND finish > ${time.from}${lock ? '\nFOR UPDATE' : ''}`,
    say: (seen) => `ищет брони с ${time.from} до ${time.to} и находит ${seen.clash.length}`,
    brief: (rows) => String(rows.length),
  });
  const insertBooking = (name, time, extra) => ({
    op: 'write',
    key: `booking-${name}`,
    when: (seen) => seen.clash.length === 0,
    value: () => time,
    sql: () => `INSERT INTO bookings\nVALUES (${time.from}, ${time.to})`,
    say: () => `вставляет бронь с ${time.from} до ${time.to}`,
    refusal: 'не бронирует: время уже занято',
    ...extra,
  });
  const bookHall = {
    naive: (name, time) => [findClash(time, { lock: false }), insertBooking(name, time), COMMIT],
    forUpdate: (name, time) => [findClash(time, { lock: true }), insertBooking(name, time), COMMIT],
    slots: (name, time) => {
      const check = findClash(time, { lock: false });
      const lockSlots = { op: 'scan', where: (value, key) => key.startsWith('slot') && value >= time.from && value < time.to, as: 'slots', lock: 'forUpdate' };
      const both = { ...check, op: 'batch', steps: [lockSlots, check], sql: () => `SELECT * FROM slots\nWHERE hour IN (${time.from}, ${time.from + 1})\nFOR UPDATE;\nSELECT count(*)\nFROM bookings …` };
      return [{ ...both, say: (seen) => `запирает часы ${time.from} и ${time.from + 1}, затем ищет брони и находит ${seen.clash.length}` }, insertBooking(name, time), COMMIT];
    },
    constraint: (name, time) => [findClash(time, { lock: false }), insertBooking(name, time, { unique: overlap }), COMMIT],
  };
  const CLUB = { from: 18, to: 20 };
  const PARTY = { from: 19, to: 21 };
  const bookingsIn = ({ rows }) => Object.keys(rows).filter((key) => key.startsWith('booking'));

  const both = (make, first, second) => [make(...first), make(...second)];

  return {
    price: {
      title: 'Цена, которой не было',
      rule: 'Билет стоит 400 ₽. Администратор по ошибке ставит 40 и сразу отменяет. Касса не должна продать билет за 40.',
      actors: ['Администратор', 'Касса'],
      seed: { price: 400 },
      variants: {
        naive: {
          programs: [
            [
              { op: 'write', key: 'price', value: () => 40, sql: () => 'UPDATE session\nSET price = 40', say: () => 'ставит цену 40 ₽ вместо 400' },
              { op: 'rollback', sql: () => 'ROLLBACK', say: () => 'замечает ошибку и откатывает изменение' },
            ],
            [
              { op: 'read', key: 'price', as: 'price', sql: () => 'SELECT price\nFROM session', say: (seen) => `видит цену ${rub(seen.price)}`, brief: rub },
              { op: 'write', key: 'sale', value: (seen) => seen.price, sql: (seen) => `INSERT INTO sales\nVALUES (${seen.price})`, say: (seen) => `продаёт билет за ${rub(seen.price)}` },
              COMMIT,
            ],
          ],
        },
      },
      isRight: ({ rows }) => rows.sale === 400,
      verdict: ({ rows }) => (rows.sale === 400 ? 'Билет продан за 400 ₽.' : 'Билет продан за 40 ₽. Такой цены в базе никогда не было: её отменили.'),
    },
    posters: {
      title: 'Две афиши',
      rule: 'Двое одновременно меняют фильм на 19:00: сначала на сайте, потом на экране у зала. Фильм должен совпасть.',
      actors: ['Администратор', 'Менеджер'],
      seed: { site: 'мультфильм', hall: 'мультфильм' },
      variants: { naive: { programs: both(announce, ['комедия'], ['хоррор']) } },
      isRight: ({ rows }) => rows.site === rows.hall,
      verdict: ({ rows }) => (rows.site === rows.hall ? `И на сайте, и у зала один фильм: ${rows.site}.` : `На сайте ${rows.site}, а в зале ${rows.hall}. Зрители купят билет не на тот фильм.`),
    },
    cash: {
      title: 'Касса и сейф',
      rule: 'В кассе 6 000 ₽, в сейфе 4 000 ₽. Кассир переносит 1 000 ₽ в сейф, а бухгалтер в это время считает деньги. Всего всегда 10 000 ₽.',
      actors: ['Кассир', 'Бухгалтер'],
      seed: { till: 6000, safe: 4000 },
      variants: {
        naive: {
          programs: [
            [
              { op: 'write', key: 'till', value: (seen, current) => current - 1000, sql: () => 'UPDATE till\nSET rub = rub - 1000', say: () => 'забирает 1 000 ₽ из кассы' },
              { op: 'write', key: 'safe', value: (seen, current) => current + 1000, sql: () => 'UPDATE safe\nSET rub = rub + 1000', say: () => 'кладёт 1 000 ₽ в сейф' },
              COMMIT,
            ],
            [
              { op: 'read', key: 'safe', as: 'safe', sql: () => 'SELECT rub\nFROM safe', say: (seen) => `видит в сейфе ${rub(seen.safe)}`, brief: rub },
              { op: 'read', key: 'till', as: 'till', sql: () => 'SELECT rub\nFROM till', say: (seen) => `видит в кассе ${rub(seen.till)}`, brief: rub },
              { ...COMMIT, say: (seen) => `заканчивает подсчёт: ${rub(seen.safe + seen.till)}` },
            ],
          ],
        },
      },
      isRight: ({ seen }) => seen[1].safe + seen[1].till === 10000,
      verdict: ({ seen }) => {
        const total = seen[1].safe + seen[1].till;
        if (total === 10000) return 'Бухгалтер насчитал 10 000 ₽. Всё сходится.';
        return `Бухгалтер насчитал ${rub(total)}. ${total < 10000 ? 'Тысяча рублей будто пропала' : 'Появилась лишняя тысяча'}, хотя деньги на месте.`;
      },
    },
    stock: {
      title: 'Очки на складе',
      rule: 'На складе 10 пар 3D-очков. Первая касса выдаёт 2 пары, вторая 3. Должно остаться 5.',
      actors: ['Касса 1', 'Касса 2'],
      seed: { stock: 10 },
      variants: {
        naive: { label: 'Прочитать, посчитать, записать', programs: both(takeGlasses.naive, [2], [3]) },
        atomic: { label: 'Один UPDATE', programs: both(takeGlasses.atomic, [2], [3]) },
        forUpdate: { label: 'SELECT … FOR UPDATE', programs: both(takeGlasses.forUpdate, [2], [3]) },
        compareAndSet: { label: 'Сравнение с обменом', programs: both(takeGlasses.compareAndSet, [2], [3]) },
      },
      isRight: ({ rows }) => rows.stock === 5,
      verdict: ({ rows }) => (rows.stock === 5 ? 'В базе 5 пар, как и на полке. Учтены обе выдачи.' : `В базе ${rows.stock}, а на полке 5. Выдача ${rows.stock === 7 ? 'первой' : 'второй'} кассы стёрта.`),
    },
    exits: {
      title: 'Два выхода',
      rule: 'В зале два выхода, и хотя бы один всегда должен быть открыт. Электрик закрывает левый на ремонт, уборщик правый на мойку.',
      actors: ['Электрик', 'Уборщик'],
      seed: { 'exit-left': 'открыт', 'exit-right': 'открыт' },
      variants: {
        naive: { label: 'Проверить и закрыть', programs: both(closeExit, ['left', { lock: false }], ['right', { lock: false }]) },
        forUpdate: { label: 'Запереть всё, что прочитал', programs: both(closeExit, ['left', { lock: true }], ['right', { lock: true }]) },
      },
      isRight: ({ rows }) => Object.values(rows).includes('открыт'),
      verdict: ({ rows }) => {
        if (!Object.values(rows).includes('открыт')) return 'Закрыты оба выхода. Каждый проверил правило, и всё равно оно нарушено.';
        return `Открыт ${rows['exit-left'] === 'открыт' ? 'левый' : 'правый'} выход. Второй сотрудник увидел, что открыт только один, и отказался.`;
      },
    },
    hall: {
      title: 'Аренда зала',
      rule: 'Киноклуб хочет зал с 18 до 20, день рождения с 19 до 21. Брони не должны пересекаться.',
      actors: ['Киноклуб', 'День рождения'],
      seed: { 'slot-18': 18, 'slot-19': 19, 'slot-20': 20 },
      variants: {
        naive: { label: 'Проверить и вставить', programs: both(bookHall.naive, ['club', CLUB], ['party', PARTY]) },
        forUpdate: { label: 'Проверить с FOR UPDATE', programs: both(bookHall.forUpdate, ['club', CLUB], ['party', PARTY]) },
        slots: { label: 'Запереть строки-часы', programs: both(bookHall.slots, ['club', CLUB], ['party', PARTY]) },
        constraint: { label: 'Ограничение в базе', programs: both(bookHall.constraint, ['club', CLUB], ['party', PARTY]) },
      },
      isRight: (result) => bookingsIn(result).length === 1,
      verdict: (result) => (bookingsIn(result).length === 1 ? `Зал отдан один раз: ${bookingsIn(result)[0] === 'booking-club' ? 'киноклубу' : 'дню рождения'}.` : 'С 19 до 20 зал отдан дважды.'),
    },
  };
})();
