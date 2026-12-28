/**
 * Слой «Под капотом»: что физически лежит в базе после шага и почему шаг закончился именно так.
 * Уровень определяет устройство: версии в таблице, как в PostgreSQL; строка на месте и журнал отмены, как в InnoDB;
 * таблица замков в памяти, как в SQL Server; очередь к одному потоку.
 */
const Hood = (() => {
  const ENGINE = {
    none: 'inPlace',
    readUncommitted: 'inPlace',
    readCommitted: 'versions',
    snapshot: 'versions',
    ssi: 'versions',
    snapshotMysql: 'undo',
    twoPhase: 'locks',
    serial: 'queue',
  };
  const TITLE = {
    inPlace: 'Строка меняется на месте',
    versions: 'Версии строк, как в PostgreSQL',
    undo: 'Строка и журнал отмены, как в MySQL',
    locks: 'Замки в памяти, как в SQL Server',
    queue: 'Один поток и очередь к нему',
  };
  const ROW_NAME = {
    stock: 'qty', price: 'цена', sale: 'продажа', site: 'сайт', hall: 'у зала', till: 'касса', safe: 'сейф',
    'exit-left': 'левый', 'exit-right': 'правый', 'booking-club': 'бронь', 'booking-party': 'бронь', 'slot-18': 'час 18', 'slot-19': 'час 19', 'slot-20': 'час 20',
  };
  const FATE = { committed: 'зафиксирована', running: 'работает', aborted: 'прервана' };

  const nameOf = (tx) => `T${tx + 1}`;
  const lane = (tx) => (tx === null ? 'old' : tx === 0 ? 'one' : 'two');
  const shown = (value) => (typeof value === 'object' ? `${value.from}–${value.to}` : typeof value === 'number' ? value.toLocaleString('ru-RU') : value);
  const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  /** «101:104:102» словами: до какого номера всё видно и кто в этот момент ещё работал. */
  function readSnapshot(text) {
    const [, xmax, running] = text.split(':');
    return `видит зафиксированное до номера ${xmax}${running === '' ? '' : `, кроме ${running.replaceAll(',', ', ')}`}`;
  }

  /* ---------- Картина базы ---------- */

  const chip = (xid, owner, fate, extra = '') => `<span class="xid ${lane(owner)} ${fate}" title="${FATE[fate]}">${xid}${icon({ committed: 'ok', running: 'dots', aborted: 'broken' }[fate])}</span>${extra}`;
  const viewers = (seenBy) => seenBy.map((tx) => `<span class="viewer ${lane(tx)}">${icon('eye')}${nameOf(tx)}</span>`).join('') || '<span class="nobody">никто</span>';

  function sessionLines({ picture, level }) {
    return picture.sessions.map(({ xid, snapshot, waitsForXid, waitsFor }, tx) => {
      const state = picture.states[tx];
      const number = xid === null ? 'номера ещё нет' : `номер ${xid}`;
      const doing = { active: 'работает', waiting: `ждёт конца ${waitsForXid ?? nameOf(waitsFor)}`, finished: 'закончила', aborted: 'прервана' }[state];
      const isOpen = state === 'active' || state === 'waiting';
      const usesSnapshot = isOpen && Model.LEVELS[level].reads !== 'latest';
      const view = usesSnapshot ? `<small>${Model.LEVELS[level].reads === 'snapshot' ? 'снимок' : 'новый SELECT возьмёт снимок'} <code>${snapshot}</code></small>` : '';
      const marks = level === 'ssi' && picture.marks[tx].length > 0 ? `<small>отметки о чтении: ${picture.marks[tx].map(({ key, isStale }) => `${ROW_NAME[key]}${isStale ? ' (уже изменён)' : ''}`).join(', ')}</small>` : '';
      return `<li><b class="${lane(tx)}">${nameOf(tx)}</b><span>${number}, ${doing}${view}${marks}</span></li>`;
    });
  }

  function versionsTable(heap, { isUndo }) {
    const names = new Set(heap.map(({ key }) => ROW_NAME[key]));
    const isNamed = names.size > 1;
    const rows = heap.map((row) => {
      const mark = row.xmax === null ? '<span class="nobody">нет</span>' : chip(row.xmax, row.xmaxOwner, row.xmaxState, row.xmaxKind === 'locked' ? '<small>замок</small>' : '');
      return `<tr class="${row.state}">${isNamed ? `<th scope="row">${ROW_NAME[row.key]}</th>` : ''}<td class="value">${shown(row.value)}</td><td>${chip(row.xmin, row.xminOwner, row.state)}</td>${isUndo ? '' : `<td>${mark}</td>`}<td>${viewers(row.seenBy)}</td></tr>`;
    });
    return `<table class="versions-table"><thead><tr>${isNamed ? '<td></td>' : ''}<th scope="col">${isNamed ? 'значение' : [...names][0]}</th><th scope="col">создала</th>${isUndo ? '' : '<th scope="col">заменила</th>'}<th scope="col">видит</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }

  const views = {
    versions: ({ picture, level }) => `${versionsTable(picture.heap, { isUndo: false })}<ul class="sessions">${sessionLines({ picture, level }).join('')}</ul>`,
    undo({ picture, level }) {
      const live = picture.heap.filter(({ state }) => state !== 'aborted');
      const history = live.slice(0, -1).reverse();
      return `<p class="part-name">В строке</p>${versionsTable(live.slice(-1), { isUndo: true })}<p class="part-name">В журнале отмены</p>${history.length === 0 ? '<p class="nobody">пусто</p>' : versionsTable(history, { isUndo: true })}<ul class="sessions">${sessionLines({ picture, level }).join('')}</ul>`;
    },
    inPlace({ picture }) {
      const keys = Object.keys(picture.rows);
      const lines = keys.map((key) => {
        const latest = picture.heap.filter((row) => row.key === key && row.state !== 'aborted').at(-1);
        const holder = picture.locked.findIndex((locked) => locked.includes(key));
        const writer = latest.xminOwner === null ? 'исходное значение' : `записала ${nameOf(latest.xminOwner)}`;
        return `<tr><th scope="row">${ROW_NAME[key]}</th><td class="value">${shown(latest.value)}</td><td>${writer}</td><td>${holder === -1 ? '<span class="nobody">замка нет</span>' : `<span class="held ${lane(holder)}">X ${nameOf(holder)}</span>`}</td></tr>`;
      });
      return `<table class="versions-table"><tbody>${lines.join('')}</tbody></table>`;
    },
    locks({ picture, programs, result, index }) {
      const keys = Object.keys(picture.rows);
      const lines = keys.map((key) => {
        const holders = [0, 1].flatMap((tx) => (picture.locked[tx].includes(key) ? [{ tx, mode: 'X' }] : picture.marks[tx].some((mark) => mark.key === key) ? [{ tx, mode: 'S' }] : []));
        const held = holders.map(({ tx, mode }) => `<span class="held ${lane(tx)}">${mode} ${nameOf(tx)}</span>`).join('') || '<span class="nobody">свободна</span>';
        return `<tr><th scope="row">${ROW_NAME[key]}</th><td class="value">${shown(picture.heap.filter((row) => row.key === key && row.state !== 'aborted').at(-1).value)}</td><td>${held}</td></tr>`;
      });
      const event = result.events[index];
      const waits = picture.sessions.flatMap(({ waitsFor }, tx) => {
        if (waitsFor === null) return [];
        const step = programs[tx][result.events.slice(0, index + 1).findLast((each) => each.tx === tx).step];
        return [`<li><b class="${lane(tx)}">${nameOf(tx)}</b><span>просит ${step.op === 'write' ? `X на «${ROW_NAME[step.key]}»` : 'S на прочитанное'}, ждёт ${nameOf(waitsFor)}</span></li>`];
      });
      const ring = event.reason === 'deadlock' ? `<li><span>Кольцо: ${nameOf(event.by)} ждёт ${nameOf(event.tx)}, ${nameOf(event.tx)} ждёт ${nameOf(event.by)}. ${nameOf(event.tx)} прервана.</span></li>` : '';
      return `<table class="versions-table"><thead><tr><td></td><th scope="col">значение</th><th scope="col">кто держит</th></tr></thead><tbody>${lines.join('')}</tbody></table><ul class="sessions">${waits.join('')}${ring || (waits.length === 0 ? '<li><span class="nobody">никто никого не ждёт</span></li>' : '')}</ul>`;
    },
    queue({ picture }) {
      const waiting = picture.states.findIndex((state) => state === 'waiting');
      const running = picture.states.findIndex((state, tx) => state === 'active' && tx !== waiting && picture.sessions[tx].snapshot !== null && Object.keys(picture.seen[tx]).length > 0);
      const row = (label, tx, empty) => `<li><span class="part-name">${label}</span>${tx === -1 ? `<span class="nobody">${empty}</span>` : `<span class="held ${lane(tx)}">${nameOf(tx)}</span>`}</li>`;
      return `<ul class="sessions queue-view">${row('Выполняется', running, 'поток свободен')}${row('В очереди', waiting, 'пусто')}</ul>`;
    },
  };

  function view({ story, programs, level, result, index }) {
    const picture = index < 0 ? result.start : result.events[index].picture;
    const engine = ENGINE[level];
    return `<div class="hood-view" data-engine="${engine}" data-story="${story}"><p class="hood-title">${TITLE[engine]}</p>${views[engine]({ picture, level, programs, result, index: Math.max(index, 0) })}</div>`;
  }

  /* ---------- Объяснения к шагу ---------- */

  /** Всё, что нужно объяснению: кто действует, с какими номерами, что лежало в строке до шага и что стало. */
  function context({ programs, level, result, index }) {
    const event = result.events[index];
    const before = index === 0 ? result.start : result.events[index - 1].picture;
    const step = programs[event.tx][event.step];
    const rival = 1 - event.tx;
    const own = event.picture.sessions[event.tx];
    const lastXid = (tx) => event.picture.heap.flatMap((row) => [row.xminOwner === tx ? row.xmin : 0, row.xmaxOwner === tx ? row.xmax : 0]).reduce((a, b) => Math.max(a, b), 0);
    const live = before.heap.filter((row) => row.key === step.key && row.state !== 'aborted');
    return {
      event, step, level, before,
      who: nameOf(event.tx),
      other: nameOf(rival),
      xid: own.xid ?? before.sessions[event.tx].xid,
      hadXid: before.sessions[event.tx].xid !== null,
      otherXid: before.sessions[rival].xid ?? event.picture.sessions[rival].xid ?? (lastXid(rival) || nameOf(rival)),
      otherFailed: before.states[rival] === 'aborted' || event.picture.states[rival] === 'aborted',
      seen: event.picture.seen[event.tx],
      snapshot: before.sessions[event.tx].snapshot,
      old: live.at(-1),
      now: event.value,
      isFirst: event.step === 0,
    };
  }

  /** Версия, которую транзакция обошла стороной, потому что её создатель для неё ещё «не закончил». */
  const skipped = ({ event }) => event.picture.heap.findLast((row) => row.xminOwner === 1 - event.tx && row.state !== 'aborted' && !row.seenBy.includes(event.tx) && !row.key.startsWith('slot'));

  const isLocking = (step) => step.lock === 'forUpdate' || step.op === 'batch';
  const stuckUntilEnd = ({ who }) => `Эта транзакция ещё работает и может откатиться. Поэтому ${who} засыпает и ждёт не конца её команды, а её COMMIT или ROLLBACK: только тогда станет ясно, какая версия настоящая.`;

  /** Откуда читатель знает, что чужая транзакция закончила и чем: сначала список работающих, потом журнал статусов. */
  function explainFate({ event }) {
    const theirs = event.picture.heap.filter((row) => row.xminOwner === 1 - event.tx && !row.key.startsWith('slot'));
    const garbage = theirs.find((row) => row.state === 'aborted');
    const real = theirs.find((row) => row.state === 'committed' && row.seenBy.includes(event.tx));
    if (garbage !== undefined) return `Среди работающих ${garbage.xmin} уже нет, но журнал статусов говорит: прервана. Значит, её версия «${shown(garbage.value)}» — мусор, а пометка на прежней не считается.`;
    if (real !== undefined) return `Версию «${shown(real.value)}» создала ${real.xmin}. Среди работающих её уже нет, а журнал статусов говорит: зафиксирована. Значит, версия настоящая.`;
    return 'Подходит версия, чей создатель давно закончил и зафиксирован, а заменить её ещё никто не успел.';
  }

  function explainVersionedRead(c) {
    const { event, step, who, level, isFirst } = c;
    if (isLocking(step)) return explainLockingRead(c);
    const keepsSnapshot = Model.LEVELS[level].reads === 'snapshot';
    const snapshot = keepsSnapshot ? (isFirst ? `Первый SELECT сделал снимок, и он останется у ${who} до конца транзакции.` : `Снимок у ${who} прежний, с первого SELECT.`) : `SELECT берёт свежий снимок, только для этой команды.`;
    const passed = skipped(c);
    const appeared = !keepsSnapshot && !isFirst ? event.picture.heap.find((row) => row.xminOwner === 1 - event.tx && row.state === 'committed' && row.key === step.key) : undefined;
    if (appeared !== undefined) return `У этой команды свой, новый снимок. Между двумя SELECT успела зафиксироваться ${appeared.xmin}, и её версия, «${shown(appeared.value)}», уже видна. Первый SELECT смотрел в прежний снимок, поэтому два числа относятся к разным моментам.`;
    const why = passed === undefined ? explainFate(c) : passed.state === 'running' ? `Версию «${shown(passed.value)}» создала ${passed.xmin}. Она есть среди работающих, поэтому ${who} эту версию пропускает и берёт прежнюю.` : `Версию «${shown(passed.value)}» создала ${passed.xmin}. Сейчас она уже зафиксирована, но в снимке ${who} ещё не закончила, а верят снимку. Поэтому ${who} эту версию не видит.`;
    const mark = level === 'ssi' ? ` На прочитанном остаётся отметка SIReadLock: она никого не держит, но позже покажет, не устарело ли чтение.` : ' Замков на строки чтение не берёт и чужих не ждёт.';
    return `${snapshot} ${why}${mark}`;
  }

  function explainLockingRead({ event, who, other, xid, seen, step, level }) {
    const found = event.picture.locked[event.tx].length;
    if (found === 0) return `Замок хранится внутри найденной строки. Строк нет, и записать его некуда: ${who} не заперла ничего.`;
    const locked = step.op === 'batch' ? 'строки-часы' : 'найденные строки';
    const start = event.resumed ? `${other} закончила. ${who} берёт свежие версии, заново проверяет условие и вписывает в них свой номер ${xid}.` : `${who} получает номер ${xid} и вписывает его в ${locked} с пометкой «только замок». Новых версий не появляется.`;
    const extra = event.resumed && Array.isArray(seen.open) && seen.open.length < 2 ? ' Один выход уже закрыт и под условие не подходит, но замок на нём всё равно останется до конца транзакции.' : '';
    const check = step.op === 'batch' ? (seen.clash.length > 0 ? ' Вторая команда ищет брони по новому снимку и уже видит чужую.' : event.resumed && Model.LEVELS[level].reads === 'snapshot' ? ' Но вторая команда ищет брони по снимку, сделанному ещё до ожидания, и чужую не видит.' : ' Вторая команда ищет брони и чужих не находит.') : ' Писать в них и запирать их другим нельзя, а обычный SELECT пометку не замечает.';
    return `${start}${extra}${check}`;
  }

  function explainVersionedWrite({ event, step, who, other, xid, hadXid, otherXid, otherFailed, old, now, seen }) {
    const number = hadXid ? `Номер у ${who} уже есть, ${xid}.` : `${who} получает номер ${xid}.`;
    if (old === undefined) return `${number} Новая строка ложится в таблицу с пометкой «создала ${xid}», и до фиксации её видит только сама ${who}. Старой версии нет, значит, нет и замка, о который споткнулся бы кто-то другой.`;
    if (!event.resumed) return `${number} Старую версию, «${shown(old.value)}», база не стирает: вписывает в поле «заменила» номер ${xid} и кладёт рядом новую, «${shown(now)}». Этот номер в старой версии и есть исключительный замок.`;
    const wakeUp = `${otherFailed ? `${other} прервана` : `${otherXid} зафиксирована`}, ждать больше нечего. ${who} берёт свежую версию, «${shown(old.value)}», заново проверяет WHERE и кладёт следующую, «${shown(now)}».`;
    if (step.key !== 'stock') return wakeUp;
    return seen.qty === undefined ? `${wakeUp} Вычитает сама база, уже от ${old.value}, поэтому чужая выдача не пропала.` : `${wakeUp} Но число ${now} касса посчитала ещё от ${seen.qty}, до ожидания. Про ${old.value} эта команда ничего не знает.`;
  }

  function explainVersionedWait(c) {
    const { step, who, otherXid, before } = c;
    if (step.unique !== undefined) return `Строка ${who} уже лежит в таблице. Проверяя индекс, база нашла в нём пересекающуюся бронь от ${otherXid}. ${stuckUntilEnd(c)}`;
    if (isLocking(step)) return `${who} хочет вписать в строку свой номер, но там уже стоит ${otherXid}. ${stuckUntilEnd(c)}`;
    const target = before.heap.findLast((row) => row.key === step.key && row.xmax !== null);
    return `${who} находит версию «${shown(target.value)}» и видит в поле «заменила» номер ${otherXid}. ${stuckUntilEnd(c)}`;
  }

  function explainVersionedStop({ event, who, other, xid, otherXid, old, snapshot, seen }) {
    return {
      newerVersion: `${otherXid} зафиксирована. Но снимок ${who}, ${snapshot}, ${readSnapshot(snapshot)}, а ${otherXid} туда не попадает. Значит, ${who} решала, не зная об этом изменении. На этом уровне писать поверх нельзя: ошибка 40001.`,
      staleRead: `Перед фиксацией база проверяет отметки о чтении. ${who} прочитала строку, которую заменила ${otherXid}, а ${other} прочитала строку, которую заменила ${xid}. В какую очередь их ни ставь, вторая должна была увидеть работу первой. PostgreSQL иногда прерывает ещё раньше, прямо на записи.`,
      valueChanged: `После ожидания ${who} берёт свежую версию, «${shown(old?.value ?? '')}», и заново проверяет WHERE qty = ${seen.qty}. Условие больше не выполняется: обновлено 0 строк, и приложение понимает, что опоздало.`,
      constraint: `${otherXid} зафиксирована, её бронь настоящая. Проверка индекса не проходит: ошибка 23P01. Строка ${who} остаётся в таблице мусором.`,
    }[event.reason];
  }

  const explainEnd = {
    commit: ({ who, xid }) => (xid === null ? `${who} ничего не меняла, номера у неё нет, и в журнал писать нечего.` : `База пишет в журнал изменений (WAL), что ${xid} зафиксирована, и ждёт, пока запись ляжет на диск. Потом отмечает это в журнале статусов и вычёркивает ${xid} из списка работающих: новые снимки увидят её законченной. Версии строк она не трогает. Замки снимаются последними, и ждущие просыпаются.`),
    rollback: ({ xid, event }) => `В журнале статусов ${xid} помечена прерванной. Версия «${shown(event.picture.heap.findLast((row) => row.xmin === xid).value)}» остаётся в таблице мусором до уборки (VACUUM), а номер ${xid} в старой версии больше ничего не значит. Поэтому откат мгновенный, сколько бы строк ни изменилось.`,
    refuse: ({ who }) => `Отказаться решил код. База об этом не знает: для неё ${who} просто ничего не записала.`,
  };

  const versions = {
    read: explainVersionedRead,
    scan: explainVersionedRead,
    write: explainVersionedWrite,
    wait: explainVersionedWait,
    abort: explainVersionedStop,
    reject: explainVersionedStop,
    ...explainEnd,
  };

  const undo = {
    ...versions,
    read(c) {
      const { event, step, who, before, isFirst } = c;
      if (isLocking(step)) return `Запирающее чтение берёт свежее значение, «${shown(event.value)}», мимо снимка и ставит на строку исключительный замок до конца ${who}.${event.resumed ? ` Поэтому после ожидания ${who} видит чужое изменение.` : ''}`;
      const latest = before.heap.filter(({ state }) => state !== 'aborted').at(-1);
      const start = isFirst ? 'InnoDB делает снимок (read view) на первом SELECT.' : 'Снимок прежний.';
      return latest.value === event.value ? `${start} В строке лежит то, что снимку видно, поэтому журнал отмены не нужен. Замков обычное чтение не берёт.` : `${start} В строке уже «${shown(latest.value)}» от ${latest.xmin}, а снимку она не видна. InnoDB идёт по ссылке в журнал отмены и достаёт прежнее значение, «${shown(event.value)}».`;
    },
    write({ event, who, other, old, now, seen }) {
      if (!event.resumed) return `InnoDB меняет строку на месте, а прежнее значение, «${shown(old.value)}», уносит в журнал отмены. На строке остаётся исключительный замок до конца ${who}.`;
      if (seen.qty === undefined) return `${other} закончила. InnoDB берёт самое свежее значение, ${old.value}, и вычитает уже от него.`;
      return `${other} закончила. InnoDB пишет поверх самого свежего значения, ${old.value}, хотя снимок ${who} показывает ${seen.qty}. Сверять их он не станет: ошибки не будет, и чужая выдача потеряется.`;
    },
    wait: ({ who, other }) => `На строке исключительный замок ${other}. Он снимется только вместе с её COMMIT или ROLLBACK, и ${who} ждёт.`,
    commit: ({ who }) => `Фиксация записана в журнал, замки ${who} сняты. Прежние значения останутся в журнале отмены, пока их может увидеть чей-нибудь снимок.`,
  };

  const locks = {
    ...versions,
    scan: ({ event, who, other }) => `${event.resumed ? `${other} закончила и отпустила замки. ` : ''}${who} берёт общий замок (S) на каждую прочитанную строку. Общие замки уживаются друг с другом, поэтому читать могут обе. Держатся они до конца транзакции.`,
    write: ({ event, who, other }) => `${event.resumed ? `${other} ${event.picture.states[1 - event.tx] === 'aborted' ? 'прервана' : 'закончила'}, её замков на строке больше нет. ` : ''}Чтобы писать, нужен исключительный замок (X). Он не уживается ни с каким другим. На строке никого, кроме ${who}, и значение меняется прямо на месте.`,
    wait: ({ step, who, other }) => (step.op === 'write' ? `${who} просит исключительный замок (X), а на строке ещё стоит общий замок (S) ${other}. Вместе они не уживаются, а отпустит его ${other} только в конце.` : `На строке исключительный замок (X) ${other}. Он не пускает никого, даже читателей, до конца ${other}.`),
    abort: ({ who, other }) => `Менеджер замков идёт по цепочке ожиданий: ${other} ждёт ${who}, ${who} ждёт ${other}. Кольцо само не распадётся, поэтому ${who} прерывают, а её замки отпускают.`,
    commit: ({ who }) => `Наступает вторая фаза: ${who} отпускает все свои замки сразу, и S, и X. По одному раньше срока нельзя: кто-то успел бы вклиниться между её шагами.`,
  };

  const queue = {
    ...versions,
    scan: ({ who, other, event }) => `${event.resumed ? `${other} закончила, поток берёт из очереди ${who}. ` : ''}Поток один, и он занят ${who}. Замки и версии не нужны: рядом просто никого нет.`,
    write: ({ who }) => `Тот же поток выполняет следующую команду ${who}. Между двумя командами никто не вклинится.`,
    wait: ({ who, other }) => `${who} стоит в очереди. Её первая команда начнётся, когда поток закончит ${other}.`,
    commit: ({ who }) => `${who} закончила, поток свободен и может взять следующую транзакцию.`,
  };

  const inPlace = {
    ...versions,
    read: ({ level, event }) => (level === 'none' ? `База отдаёт то, что лежит в строке сейчас: «${shown(event.value)}».` : `SELECT здесь не берёт замков и чужие не проверяет. Он читает то, что лежит в строке сейчас, «${shown(event.value)}», даже если это ещё не зафиксировано.`),
    write: ({ level, who, old, now }) => (level === 'none' ? `Значение «${shown(now)}» записано прямо поверх «${shown(old.value)}». Замка нет, и никто не спросил, закончил ли предыдущий.` : old === undefined ? `Новая строка, «${shown(now)}», ложится в таблицу.` : `Значение «${shown(now)}» записано поверх «${shown(old.value)}». На строке остаётся исключительный замок до конца ${who}, но читателей он на этом уровне не останавливает.`),
    commit: ({ level, who }) => (level === 'none' ? 'Фиксировать уже нечего: каждая запись вступила в силу сразу.' : `${who} отпускает замки, изменения записаны в журнал как окончательные.`),
    rollback: () => 'База достаёт прежнее значение из журнала и возвращает его в строку. Но тот, кто успел прочитать, уже ушёл с неверным числом.',
  };

  const EXPLAIN = { versions, undo, locks, queue, inPlace };

  function explain({ story, programs, level, result, index }) {
    const event = result.events[index];
    return EXPLAIN[ENGINE[level]][event.type]({ ...context({ programs, level, result, index }), story });
  }

  return { view, explain, readSnapshot };
})();
