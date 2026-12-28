/**
 * Картинки на «экране»: рисуют состояние базы после шага. Каждая функция получает картину из модели
 * (что зафиксировано, что записано, но не зафиксировано, что прочитала каждая транзакция) и возвращает SVG.
 */
const Figures = (() => {
  const INK = 'var(--screen-ink)';
  const SOFT = 'var(--screen-2)';
  const LINE = 'var(--screen-line)';
  const BAD = 'var(--on-bad)';
  const OWNER = ['var(--on-one)', 'var(--on-two)'];
  const thousands = (amount) => amount.toLocaleString('ru-RU');

  const text = (x, y, content, { size = 13, weight = 400, fill = INK, anchor = 'start', title = false, pulse = false } = {}) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${title ? ' style="font-family:var(--title)"' : ''}${pulse ? ' class="pulse"' : ''}>${content}</text>`;
  const box = (x, y, width, height, { fill = 'none', stroke = LINE, dash = '', radius = 5, thick = 1.5, extra = '' } = {}) =>
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${thick}"${dash ? ` stroke-dasharray="${dash}"` : ''} ${extra}/>`;
  const padlock = (x, y, tx) =>
    `<g transform="translate(${x} ${y})" fill="none" stroke="${OWNER[tx]}" stroke-width="2"><path d="M3 7V4.5a3.5 3.5 0 0 1 7 0V7"/><rect x="0" y="7" width="13" height="9" rx="2" fill="${OWNER[tx]}"/></g>`;
  const svg = (label, content) => `<svg viewBox="0 0 340 214" role="img" aria-label="${label}">${content}</svg>`;

  const holder = (picture, key) => picture.locked.findIndex((keys) => keys.includes(key));
  const pendingOf = (picture, key) => picture.rows[key]?.pending.at(-1);
  /** Глаз: транзакция прочитала строку. Перечёркнутый красный — прочитанное уже изменили. */
  const eye = (x, y, tx, isStale) =>
    `<g transform="translate(${x} ${y})" fill="none" stroke="${isStale ? BAD : OWNER[tx]}" stroke-width="2"${isStale ? ' class="pulse"' : ''}><path d="M0 6q9-11 18 0q-9 11-18 0z"/><circle cx="9" cy="6" r="2" fill="currentColor"/>${isStale ? '<path d="M1 14L17-2" stroke-width="3"/>' : ''}</g>`;
  const eyes = (picture, key, x, y) =>
    picture.marks
      .flatMap((marks, tx) => marks.filter((mark) => mark.key === key).map(({ isStale }) => ({ tx, isStale })))
      .map(({ tx, isStale }, index) => eye(x + index * 25, y, tx, isStale))
      .join('');
  const isOver = (picture) => picture.states.every((state) => state === 'finished');

  function stock(picture) {
    const { committed, pending } = picture.rows.stock;
    const hasGiven = picture.states.map((state, tx) => state === 'finished' || pending.some((version) => version.tx === tx));
    const ownerOf = (index) => (index < 2 ? 0 : index < 5 ? 1 : null);
    const glasses = (x, y, tint) =>
      `<g transform="translate(${x} ${y})" fill="${tint === null ? 'none' : tint}" fill-opacity=".28" stroke="${tint ?? INK}" stroke-width="2"><rect x="1" y="1" width="12" height="9" rx="3"/><rect x="18" y="1" width="12" height="9" rx="3"/><path d="M13 4q2.5-2 5 0" fill="none"/></g>`;
    const items = Array.from({ length: 10 }, (_, index) => {
      const tx = ownerOf(index);
      if (tx !== null && hasGiven[tx]) return glasses(18 + index * 37 + (tx === 1 ? 14 : 0), 150, OWNER[tx]);
      return glasses(18 + (index % 5) * 37, 46 + Math.floor(index / 5) * 32, null);
    });
    const left = 10 - (hasGiven[0] ? 2 : 0) - (hasGiven[1] ? 3 : 0);
    const isWrong = isOver(picture) && committed !== left;
    return svg(`На полке ${left}, в базе ${committed}`, [
      text(18, 28, `На полке ${left}`, { size: 15, weight: 700 }),
      `<path d="M14 63h188M14 95h188" stroke="${SOFT}" stroke-width="3"/>`,
      text(18, 138, hasGiven.some(Boolean) ? 'Выдано' : 'Ещё ничего не выдано', { fill: SOFT }),
      ...items,
      hasGiven[0] ? text(18, 182, 'касса 1', { fill: OWNER[0], weight: 700 }) : '',
      hasGiven[1] ? text(106, 182, 'касса 2', { fill: OWNER[1], weight: 700 }) : '',
      `<path d="M222 18v178" stroke="${LINE}"/>`,
      text(238, 28, 'В базе', { size: 15, weight: 700 }),
      text(236, 96, committed, { size: 66, weight: 600, title: true, fill: isWrong ? BAD : INK, pulse: true }),
      ...pending.map(({ tx, value }, index) => text(238, 122 + index * 18, `T${tx + 1} пишет ${value}`, { fill: OWNER[tx], weight: 700 })),
      holder(picture, 'stock') >= 0 ? padlock(300, 14, holder(picture, 'stock')) : '',
      isWrong ? text(238, 122, 'не сходится', { fill: BAD, weight: 700 }) : '',
    ].join(''));
  }

  function price(picture) {
    const { committed } = picture.rows.price;
    const mistake = pendingOf(picture, 'price');
    const seen = picture.seen[1].price;
    const sale = picture.rows.sale?.committed ?? pendingOf(picture, 'sale')?.value;
    const tone = (value) => (value === 40 ? BAD : OWNER[1]);
    return svg(`Цена в базе ${committed}, касса видела ${seen ?? 'ещё ничего'}`, [
      text(18, 28, 'Цена в базе', { size: 15, weight: 700 }),
      `<path d="M18 40h150v24a9 9 0 0 0 0 18v24h-150v-24a9 9 0 0 0 0-18z" fill="var(--screen-soft)" stroke="${SOFT}" stroke-width="1.5"/>`,
      text(93, 87, `${committed} ₽`, { size: 36, weight: 600, title: true, anchor: 'middle' }),
      mistake === undefined ? '' : `<g class="pulse"><g transform="rotate(-4 90 150)">${box(24, 122, 142, 56, { fill: 'var(--screen)', stroke: OWNER[0], dash: '6 4', thick: 2 })}${text(95, 148, `${mistake.value} ₽`, { size: 24, weight: 600, title: true, anchor: 'middle', fill: OWNER[0] })}${text(95, 168, 'T1 не зафиксировала', { size: 12, anchor: 'middle', fill: OWNER[0], weight: 700 })}</g></g>`,
      picture.states[0] === 'finished' ? text(93, 142, 'T1 откатилась:', { anchor: 'middle', fill: SOFT }) + text(93, 160, 'цены 40 ₽ больше нет', { anchor: 'middle', fill: SOFT }) : '',
      `<path d="M190 18v178" stroke="${LINE}"/>`,
      text(208, 28, 'Касса', { size: 15, weight: 700 }),
      text(208, 54, seen === undefined ? 'цену ещё не читала' : `увидела ${seen} ₽`, { fill: seen === undefined ? SOFT : tone(seen), weight: seen === undefined ? 400 : 700 }),
      sale === undefined ? '' : `<g class="pulse"><path d="M212 74h110v104l-11-7-11 7-11-7-11 7-11-7-11 7-11-7-11 7-11-7-11 7z" fill="#fff" stroke="${tone(sale)}" stroke-width="2"/>${text(267, 100, 'Билет, 19:00', { anchor: 'middle' })}${text(267, 142, `${sale} ₽`, { size: 34, weight: 600, title: true, anchor: 'middle', fill: tone(sale) })}</g>`,
    ].join(''));
  }

  /** Три маски вместо афиш: улыбка, испуг и нейтральное лицо. */
  const FACES = { комедия: 'M-17 8q17 17 34 0', хоррор: 'M-9 17a9 11 0 0 1 18 0z', мультфильм: 'M-12 11h24' };
  function posters(picture) {
    const poster = (key, label, x) => {
      const change = pendingOf(picture, key);
      const film = change?.value ?? picture.rows[key].committed;
      const tint = { комедия: OWNER[0], хоррор: OWNER[1], мультфильм: SOFT }[film];
      const lock = holder(picture, key);
      return [
        text(x + 66, 28, label, { size: 15, weight: 700, anchor: 'middle' }),
        box(x, 40, 132, 124, { fill: 'var(--screen-soft)', stroke: tint, thick: 2.5, dash: change === undefined ? '' : '7 5' }),
        `<g transform="translate(${x + 66} 86)" stroke="${tint}" stroke-width="4" stroke-linecap="round" fill="none" class="pulse"><circle r="32" stroke-width="3"/><path d="M-11-8v3M11-8v3"/><path d="${FACES[film]}"/></g>`,
        text(x + 66, 152, film, { size: 19, weight: 600, title: true, anchor: 'middle', fill: tint }),
        change === undefined ? '' : text(x + 66, 182, `T${change.tx + 1} не зафиксировала`, { size: 12, anchor: 'middle', fill: OWNER[change.tx], weight: 700 }),
        lock >= 0 ? padlock(x + 112, 46, lock) : '',
      ].join('');
    };
    const isWrong = isOver(picture) && picture.rows.site.committed !== picture.rows.hall.committed;
    return svg('Афиши на сайте и у зала', [
      poster('site', 'Сайт', 18),
      poster('hall', 'Экран у зала', 190),
      isWrong ? text(170, 112, '≠', { size: 34, weight: 700, anchor: 'middle', fill: BAD, pulse: true }) + text(170, 200, 'афиши разошлись', { size: 14, weight: 700, anchor: 'middle', fill: BAD }) : '',
    ].join(''));
  }

  function cash(picture) {
    const place = (key, label, x) => {
      const change = pendingOf(picture, key);
      const lock = holder(picture, key);
      return [
        text(x, 28, label, { size: 15, weight: 700 }),
        box(x, 38, 128, 62, { fill: 'var(--screen-soft)', stroke: SOFT }),
        text(x + 64, 80, thousands(picture.rows[key].committed), { size: 32, weight: 600, title: true, anchor: 'middle', pulse: true }),
        change === undefined ? '' : text(x + 64, 119, `T1 пишет ${thousands(change.value)}`, { anchor: 'middle', fill: OWNER[0], weight: 700 }),
        lock >= 0 ? padlock(x + 110, 14, lock) : '',
      ].join('');
    };
    const { safe, till } = picture.seen[1];
    const isCounted = safe !== undefined && till !== undefined;
    const isWrong = isCounted && safe + till !== 10000;
    const shown = (value) => (value === undefined ? '…' : thousands(value));
    return svg('Деньги в кассе и сейфе и подсчёт бухгалтера', [
      place('till', 'В кассе', 18),
      place('safe', 'В сейфе', 194),
      `<path d="M152 69h32m-9-8 9 8-9 8" fill="none" stroke="${OWNER[0]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
      text(168, 54, thousands(1000), { size: 12, anchor: 'middle', fill: OWNER[0], weight: 700 }),
      box(18, 134, 304, 62, { fill: '#fff', stroke: isWrong ? BAD : OWNER[1], thick: 2 }),
      text(32, 156, 'Бухгалтер считает', { fill: OWNER[1], weight: 700 }),
      text(32, 182, `сейф ${shown(safe)} + касса ${shown(till)} = ${isCounted ? thousands(safe + till) : '…'}`, { size: 20, weight: 600, title: true, fill: isWrong ? BAD : INK }),
    ].join(''));
  }

  function exits(picture) {
    const seats = Array.from({ length: 24 }, (_, index) => `<rect x="${108 + (index % 8) * 16}" y="${84 + Math.floor(index / 8) * 20}" width="11" height="12" rx="3" fill="${LINE}"/>`);
    const door = (key, label, x, side) => {
      const change = pendingOf(picture, key);
      const isShut = (change?.value ?? picture.rows[key].committed) === 'закрыт';
      const tint = side === -1 ? OWNER[0] : OWNER[1];
      const leaf = isShut ? `<path d="M${x} 92v44" stroke="${tint}" stroke-width="7"${change === undefined ? '' : ' stroke-dasharray="7 5"'} class="pulse"/>` : `<path d="M${x} 92l${side * 30} -16" stroke="${INK}" stroke-width="5" stroke-linecap="round"/>`;
      const anchor = side === -1 ? 'start' : 'end';
      const edge = side === -1 ? 14 : 326;
      return [
        box(x - 32, 30, 64, 24, { fill: isShut ? SOFT : '#12704f', stroke: 'none', radius: 4 }),
        text(x, 47, 'ВЫХОД', { weight: 700, anchor: 'middle', fill: '#fff' }),
        leaf,
        eyes(picture, key, side === -1 ? 14 : 281, 122),
        text(edge, 186, label, { weight: 700, anchor }),
        text(edge, 203, isShut ? (change === undefined ? 'закрыт' : `T${change.tx + 1} закрывает`) : 'открыт', { anchor, fill: isShut ? tint : SOFT, weight: isShut ? 700 : 400 }),
      ].join('');
    };
    const isTrapped = ['exit-left', 'exit-right'].every((key) => picture.rows[key].committed === 'закрыт');
    const wall = isTrapped ? BAD : INK;
    return svg('План зала с двумя выходами', [
      `<path d="M80 92V66h180v26M80 136v26h180v-26" fill="none" stroke="${wall}" stroke-width="4"/>`,
      `<path d="M120 72h100" stroke="${SOFT}" stroke-width="4" stroke-linecap="round"/>`,
      ...seats,
      door('exit-left', 'Левый', 80, -1),
      door('exit-right', 'Правый', 260, 1),
      isTrapped ? text(170, 190, 'из зала не выйти', { size: 15, weight: 700, anchor: 'middle', fill: BAD, pulse: true }) : '',
    ].join(''));
  }

  function hall(picture) {
    const WIDTH = 74;
    const at = (hour) => 59 + (hour - 18) * WIDTH;
    const hours = [18, 19, 20, 21].map((hour) => `<path d="M${at(hour)} 48v122" stroke="${LINE}"/>${text(at(hour), 188, hour, { anchor: 'middle', fill: SOFT })}`);
    const bar = (key, from, to, y, tx) => {
      const change = pendingOf(picture, key);
      const isBooked = picture.rows[key]?.committed !== undefined;
      const tone = OWNER[tx];
      const isDrawn = isBooked || change !== undefined;
      return [
        box(at(from), y, (to - from) * WIDTH, 38, { fill: isDrawn ? tone : 'none', stroke: tone, dash: isBooked ? '' : '6 4', thick: 2, extra: `fill-opacity="${isBooked ? 1 : 0.22}"${isDrawn ? ' class="pulse"' : ''}` }),
      ].join('');
    };
    const caption = (key, label, from, y, tx) => text(at(from) + 10, y + 24, label, { weight: 700, fill: picture.rows[key]?.committed === undefined ? OWNER[tx] : '#fff' });
    const booked = ['booking-club', 'booking-party'].filter((key) => picture.rows[key]?.committed !== undefined);
    const slots = [18, 19, 20].map((hour) => (holder(picture, `slot-${hour}`) >= 0 ? padlock(at(hour) + 30, 27, holder(picture, `slot-${hour}`)) : ''));
    return svg('Брони зала по часам', [
      text(18, 24, 'Зал, брони на вечер', { size: 15, weight: 700 }),
      ...hours,
      ...slots,
      bar('booking-club', 18, 20, 62, 0),
      bar('booking-party', 19, 21, 116, 1),
      booked.length === 2 ? `<rect x="${at(19)}" y="52" width="${WIDTH}" height="112" fill="${BAD}" fill-opacity=".2" stroke="${BAD}" stroke-width="2.5" class="pulse"/>${text(at(19.5), 207, 'двойная бронь', { weight: 700, anchor: 'middle', fill: BAD })}` : '',
      caption('booking-club', 'Киноклуб', 18, 62, 0),
      caption('booking-party', 'День рождения', 19, 116, 1),
    ].join(''));
  }

  return { stock, price, posters, cash, exits, hall };
})();
