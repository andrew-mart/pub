(() => {
  const root = document.documentElement;
  const one = (selector, host = document) => host.querySelector(selector);
  const all = (selector, host = document) => [...host.querySelectorAll(selector)];
  const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LOCALE = 'ru-RU';
  const decimal = (value, digits = 0) => value.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const percent = (share, digits = 0) => share.toLocaleString(LOCALE, { style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: digits });
  const lane = (tx) => (tx === 0 ? 'one' : 'two');
  const nameOf = (tx) => `T${tx + 1}`;

  const LEVEL_TEXT = {
    none: { name: 'Без изоляции', note: 'всё сразу видно всем' },
    readUncommitted: { name: 'Read uncommitted', note: 'видно незафиксированное' },
    readCommitted: { name: 'Read committed', note: 'видно зафиксированное' },
    snapshot: { name: 'Изоляция снимков', note: 'Repeatable read в PostgreSQL' },
    snapshotMysql: { name: 'Снимок в MySQL', note: 'Repeatable read в InnoDB' },
    serial: { name: 'По одной', note: 'строгая очередь' },
    twoPhase: { name: '2PL', note: 'замки и на чтение' },
    ssi: { name: 'SSI', note: 'снимок и проверка' },
  };
  const OUTCOME_TEXT = {
    clean: 'данные целы',
    waited: 'целы, но кто-то ждал',
    aborted: 'целы, но одну транзакцию откатили',
    broken: 'данные сломаны',
  };

  /** Перерисовка выше по странице не должна сдвигать то, на что человек сейчас нажимает. */
  function keepInPlace(node, change) {
    const before = node.getBoundingClientRect().top;
    change();
    scrollBy({ top: node.getBoundingClientRect().top - before, behavior: 'instant' });
  }

  /** Пересчитывает рисунок при новой ширине. Разметка, снятая со страницы при смене языка, размеров уже не имеет. */
  const onResize = (node, draw) => new ResizeObserver(() => { if (node.isConnected) draw(); }).observe(node);

  /* ---------- Пояснения к шагам ---------- */

  const ABORT_LABEL = {
    newerVersion: 'строку уже изменили',
    deadlock: 'взаимная блокировка',
    staleRead: 'прочитанное устарело',
    valueChanged: 'обновилось 0 строк',
    constraint: 'время уже занято',
  };

  function explainWait({ event, step, level }) {
    const [who, other] = [nameOf(event.tx), nameOf(event.by)];
    if (Model.LEVELS[level].oneAtATime) return `${who} ждёт очереди: пока ${other} не закончит, другие транзакции не начинаются.`;
    if (step.op !== 'write') return step.lock === undefined && step.op !== 'batch' ? `${who} ждёт: ${other} меняет эти строки, и читать их пока нельзя.` : `${who} ждёт: нужные строки заперла ${other}.`;
    if (event.picture.locked[event.by].includes(step.key)) return `${who} ждёт: эту строку уже изменила ${other} и держит замок до конца транзакции.`;
    if (step.unique !== undefined) return `${who} ждёт: ${other} вставила бронь на то же время, но ещё не зафиксировала. Базе нужно знать, чем это кончится.`;
    return `${who} ждёт: ${other} прочитала эту строку, и менять её до конца ${other} нельзя.`;
  }

  function explainStop({ event }) {
    const [who, other] = [nameOf(event.tx), nameOf(1 - event.tx)];
    return {
      newerVersion: `База прерывает ${who}: после её снимка эту строку уже изменила ${other}. Запись поверх стёрла бы чужую работу.`,
      deadlock: `Тупик: ${other} ждёт ${who}, а ${who} пришлось бы ждать ${other}. База прерывает ${who}, чтобы ${other} смогла закончить.`,
      staleRead: `База не даёт ${who} зафиксироваться: то, что она прочитала, ${other} уже изменила. Решение принято по устаревшим данным.`,
      valueChanged: `Условие WHERE не нашло строку: значение уже другое. Приложение откатывает ${who} и начинает её заново.`,
      constraint: `Ограничение не пускает вторую бронь на то же время. ${who} получает ошибку, и повторять её бесполезно.`,
    }[event.reason];
  }

  function explain({ event, step, level }) {
    const who = nameOf(event.tx);
    if (event.type === 'wait') return explainWait({ event, step, level });
    if (event.type === 'abort' || event.type === 'reject') return explainStop({ event });
    const hasRivalFailed = event.picture.states[1 - event.tx] === 'aborted';
    const before = [
      event.resumed ? `${nameOf(1 - event.tx)} ${hasRivalFailed ? 'прервана' : 'закончила'}, путь свободен.` : '',
      event.attempt > 1 && event.step === 0 ? `Приложение запускает ${who} заново.` : '',
    ].join(' ');
    const action = event.type === 'refuse' ? step.refusal : step.say(event.picture.seen[event.tx], event.value);
    const other = 1 - event.tx;
    const after = event.type === 'commit' && event.picture.marks[other].some(({ isStale }) => isStale) ? ` Теперь то, что прочитала ${nameOf(other)}, устарело.` : '';
    return `${before} ${who} ${action}.${after}`.trim();
  }

  /* ---------- Плёнки с кадрами ---------- */

  function frameContent({ event, step }) {
    const sql = `<code>${step.sql(event.picture.seen[event.tx])}</code>`;
    const tag = (name, label) => `<span class="tag">${icon(name)}${label}</span>`;
    switch (event.type) {
      case 'wait':
        return `${sql}${tag('waited', 'ждёт')}`;
      case 'abort':
        return `${tag('aborted', 'прервана')}<span>${ABORT_LABEL[event.reason]}</span>`;
      case 'reject':
        return `${tag('aborted', 'отклонена')}<span>${ABORT_LABEL[event.reason]}</span>`;
      case 'refuse':
        return `<span class="tag">Отказ</span><span>${step.refusal}</span>`;
      case 'commit':
        return `${sql}${icon('ok')}`;
      case 'rollback':
        return `${sql}${icon('aborted')}`;
      default: {
        const again = event.attempt > 1 && event.step === 0 ? '<span class="tag">Повтор</span>' : '';
        const answer = event.type === 'read' || event.type === 'scan' ? `<b>${(step.brief ?? String)(event.value)}</b>` : '';
        return `${again}${sql}${answer}${event.resumed ? tag('ok', 'дождалась') : ''}`;
      }
    }
  }

  function frame({ event, step, row, isShown, isNew }) {
    const isStop = ['wait', 'abort', 'reject', 'refuse'].includes(event.type);
    const isEnd = event.type === 'commit' || event.type === 'rollback';
    const classes = ['frame', lane(event.tx), isStop && 'stop', isEnd && 'end', !isShown && 'later', isNew && 'enter'].filter(Boolean).join(' ');
    return `<div class="${classes}" style="grid-column:${event.tx + 1};grid-row:${row}">${frameContent({ event, step })}</div>`;
  }

  /** Штриховка от кадра «ждёт» до кадра, в котором транзакция пошла дальше. */
  function hold({ events, index, shown }) {
    const { tx } = events[index];
    const next = events.findIndex((event, position) => position > index && event.tx === tx);
    const last = Math.min(next === -1 ? events.length : next, shown);
    return last > index + 1 ? `<div class="hold ${lane(tx)}" style="grid-column:${tx + 1};grid-row:${index + 3}/${last + 2}"></div>` : '';
  }

  function reels({ story, programs, events, shown, fresh, minRows }) {
    const rows = Math.max(events.length, minRows);
    const names = story.actors.map((actor, tx) => `<div class="reel-name" style="grid-column:${tx + 1};grid-row:1"><span class="t${tx + 1}">${nameOf(tx)}</span> ${actor}</div>`);
    const strips = [1, 2].map((column) => `<div class="strip" style="grid-column:${column};grid-row:2/-1">${events.length === 0 ? `<span>Здесь появятся шаги ${column === 1 ? 'первой' : 'второй'} транзакции</span>` : ''}</div>`);
    const holds = events.map((event, index) => (event.type === 'wait' && index < shown ? hold({ events, index, shown }) : ''));
    const frames = events.map((event, index) => frame({ event, step: programs[event.tx][event.step], row: index + 2, isShown: index < shown, isNew: index >= fresh && index < shown }));
    return `<div class="reels" style="grid-template-rows:auto repeat(${rows}, minmax(50px, auto))">${[...names, ...strips, ...holds, ...frames].join('')}</div>`;
  }

  /* ---------- Схема: плёнки, экран, таблица порядков ---------- */

  const toOrder = (digits) => [...digits].map((digit) => Number(digit) - 1);
  const toDigits = (order) => order.map((tx) => tx + 1).join('');
  /** Порядок «по очереди один шаг», на котором гонка видна лучше всего. */
  const alternate = ([first, second]) => Array.from({ length: Math.max(first.length, second.length) }, (_, index) => [index < first.length ? '1' : '', index < second.length ? '2' : ''].join('')).join('');

  const legend = () =>
    `<p class="legend">${['broken', 'clean', 'waited', 'aborted'].map((outcome) => `<span><i class="swatch ${outcome}">${icon(outcome)}</i>${OUTCOME_TEXT[outcome]}</span>`).join('')}</p>`;

  function mountLab(host) {
    const { story: storyId, lab: mode, presets = '' } = host.dataset;
    const story = Stories[storyId];
    const levels = host.dataset.levels.split(',');
    const isManual = mode === 'manual';
    const state = { variant: 'naive', level: host.dataset.level ?? levels[0], digits: host.dataset.order, shown: isManual ? 0 : Number(host.dataset.shown ?? Infinity), timer: null, isHoodOpen: false };
    const programs = () => story.variants[state.variant].programs;
    const trace = () => Model.run({ seed: story.seed, programs: programs() }, state.level, toOrder(state.digits));
    const survey = () => levels.map((level) => ({ level, mixes: Model.explore({ seed: story.seed, programs: programs() }, level, story.isRight) }));

    host.innerHTML = `
      <p class="rule">${story.rule}</p>
      ${host.dataset.variants === 'on' ? `<div class="pick variants" role="group" aria-label="Способ защиты">${Object.entries(story.variants).map(([id, { label }]) => `<button type="button" data-variant="${id}">${label}</button>`).join('')}</div>` : ''}
      ${presets === '' ? '' : `<div class="pick variants" role="group" aria-label="Порядок шагов">${presets.split(';').map((preset) => preset.split(/[@:]/)).map(([digits, stopAt, label]) => `<button type="button" data-preset="${digits}" data-stop="${stopAt}">${label}</button>`).join('')}</div>`}
      <div class="lab-body">
        <div class="lab-reels"></div>
        <div class="stage">
          <div class="pick lens" role="group" aria-label="Что показывает экран"><button type="button" data-lens="show">Что видно</button><button type="button" data-lens="hood">${icon('reel')}Под капотом</button></div>
          <div class="screen"></div>
          <p class="say" aria-live="polite"></p>
          <p class="how" aria-live="polite"></p>
          ${isManual ? '<div class="turns"></div>' : ''}
          <div class="moves">
            ${isManual ? '' : `<button type="button" class="btn icon" data-move="start" aria-label="В начало">${icon('start')}</button><button type="button" class="btn icon" data-move="back" aria-label="Шаг назад">${icon('back')}</button><button type="button" class="btn icon" data-move="next" aria-label="Шаг вперёд">${icon('next')}</button>`}
            <button type="button" class="btn ${isManual ? '' : 'main'}" data-move="play"></button>
            ${isManual ? '<button type="button" class="btn" data-move="reset">Сначала</button>' : ''}
          </div>
          <p class="verdict"></p>
        </div>
      </div>
      <div class="orders"><div class="orders-grid" role="group" aria-label="Все порядки шагов"></div>${legend()}</div>`;

    let drawn = 0;
    function render() {
      const result = trace();
      const { events } = result;
      const shown = Math.min(state.shown, events.length);
      const latest = events[shown - 1];
      const picture = latest?.picture ?? result.start;
      const isDone = shown === events.length && events.length > 0 && picture.states.every((each) => each === 'finished');
      one('.lab-reels', host).innerHTML = reels({ story, programs: programs(), events, shown, fresh: shown > drawn ? drawn : Infinity, minRows: isManual ? 7 : 0 });
      renderScreen(result, shown - 1, picture);
      one('.say', host).textContent = latest === undefined ? (isManual ? 'Выберите, чей шаг база выполнит первым.' : 'Листайте шаги стрелками или нажмите «Проиграть».') : explain({ event: latest, step: programs()[latest.tx][latest.step], level: state.level });
      renderVerdict(result, isDone);
      renderButtons(result, picture);
      renderSelection();
      drawn = shown;
    }

    /** Экран показывает либо зал и кассу, либо то, что в этот момент лежит в самой базе. */
    function renderScreen(result, index, picture) {
      const scene = { story: storyId, programs: programs(), level: state.level, result, index };
      const screen = one('.screen', host);
      screen.classList.toggle('open', state.isHoodOpen);
      screen.innerHTML = state.isHoodOpen ? Hood.view(scene) : Figures[storyId](picture);
      const how = one('.how', host);
      how.hidden = !state.isHoodOpen;
      how.textContent = index < 0 ? 'Исходные строки давно создала и зафиксировала транзакция с номером 100. Ещё никто ничего не сделал.' : Hood.explain(scene);
      for (const button of all('[data-lens]', host)) button.setAttribute('aria-pressed', String((button.dataset.lens === 'hood') === state.isHoodOpen));
    }

    function renderVerdict(result, isDone) {
      const isRight = isDone && story.isRight(result);
      const verdict = one('.verdict', host);
      verdict.className = `verdict${isDone ? '' : ' later'}${isDone && !isRight ? ' broken' : ''}`;
      verdict.innerHTML = isDone ? `${icon(isRight ? 'ok' : 'broken')}<span>${story.verdict(result)}</span>` : '&nbsp;';
    }

    function renderButtons({ events }, picture) {
      one('[data-move="play"]', host).textContent = state.timer === null ? (isManual ? 'Показать, как ломается' : 'Проиграть') : 'Пауза';
      if (!isManual) return;
      const taken = [...state.digits].map(Number);
      one('.turns', host).innerHTML = story.actors
        .map((actor, tx) => {
          const position = taken.filter((digit) => digit === tx + 1).length;
          const step = programs()[tx][position];
          const seen = events.at(-1)?.picture.seen[tx] ?? {};
          const isWaiting = picture.states[tx] === 'waiting';
          const isOff = state.timer !== null || step === undefined || isWaiting;
          const label = isWaiting ? 'ждёт замок' : step === undefined ? 'закончила' : `шаг ${position + 1}<code>${step.sql(seen).split('\n').at(step.op === 'write' ? 1 : 0)}</code>`;
          return `<button type="button" class="turn ${lane(tx)}" data-turn="${tx + 1}"${isOff ? ' disabled' : ''}>${actor}: ${label}</button>`;
        })
        .join('');
    }

    function renderSelection() {
      const isPartial = isManual && state.timer === null;
      for (const button of all('[data-variant]', host)) button.setAttribute('aria-pressed', String(button.dataset.variant === state.variant));
      for (const button of all('[data-preset]', host)) button.setAttribute('aria-pressed', String(button.dataset.preset === state.digits));
      for (const button of all('.level', host)) button.setAttribute('aria-pressed', String(button.dataset.level === state.level));
      for (const mix of all('.mix', host)) mix.classList.toggle('off', isPartial && !mix.dataset.order.startsWith(state.digits));
      for (const cell of all('.cell', host)) {
        const isChosen = cell.dataset.order === state.digits && cell.dataset.level === state.level;
        cell.setAttribute('aria-pressed', String(isChosen));
        cell.tabIndex = isChosen || (cell === one('.cell', host) && one('.cell[aria-pressed="true"]', host) === null) ? 0 : -1;
        cell.classList.toggle('off', isPartial && !cell.dataset.order.startsWith(state.digits));
      }
    }

    function renderGrid() {
      const rows = survey();
      const orders = rows[0].mixes.map(({ order }) => order);
      const head = orders.map((order) => `<div class="mix" data-order="${toDigits(order)}" aria-hidden="true">${order.map((tx) => `<i class="${lane(tx)}"></i>`).join('')}</div>`).join('');
      const body = rows.map(({ level, mixes }) => {
        const broken = mixes.filter(({ outcome }) => outcome === 'broken').length;
        const cells = mixes.map(({ order, outcome }) => `<button type="button" class="cell ${outcome}" data-order="${toDigits(order)}" data-level="${level}" aria-label="Порядок ${toDigits(order)}: ${OUTCOME_TEXT[outcome]}">${icon(outcome)}</button>`).join('');
        const { name, note } = LEVEL_TEXT[level];
        return `<button type="button" class="level" data-level="${level}"${levels.length === 1 ? ' disabled' : ''}><b>${name}</b><small>${note}</small></button>${cells}<span class="count${broken > 0 ? ' bad' : ''}">${broken > 0 ? `ломают <nobr>${broken} из ${mixes.length}</nobr>` : 'не ломает <nobr>ни один</nobr>'}</span>`;
      });
      const grid = one('.orders-grid', host);
      grid.style.setProperty('--n', orders.length);
      grid.innerHTML = `<span class="corner">Порядок шагов, сверху вниз</span>${head}<span class="corner"></span>${body.join('')}`;
    }

    function stop() {
      clearInterval(state.timer);
      state.timer = null;
    }
    function choose(change) {
      stop();
      Object.assign(state, change);
      drawn = Infinity;
      render();
    }
    function chooseVariant(variant) {
      state.variant = variant;
      renderGrid();
    }
    function openHood(isOpen) {
      state.isHoodOpen = isOpen;
      drawn = Infinity;
      render();
    }
    const pickOrder = (choice) => keepInPlace(one('.orders', host), () => choose({ ...choice, shown: Infinity }));
    function play() {
      if (state.timer !== null) {
        stop();
        render();
        return;
      }
      if (isManual) state.digits = alternate(programs());
      const length = trace().events.length;
      if (state.shown >= length || isManual) state.shown = 0;
      drawn = 0;
      state.timer = setInterval(() => {
        state.shown += 1;
        if (state.shown >= length) stop();
        render();
      }, isCalm() ? 1600 : 1150);
      render();
    }
    const moves = {
      play,
      start: () => choose({ shown: 0 }),
      back: () => choose({ shown: Math.max(0, Math.min(state.shown, trace().events.length) - 1) }),
      next() {
        stop();
        state.shown = Math.min(state.shown, trace().events.length) + 1;
        render();
      },
      reset: () => choose({ digits: '', shown: Infinity }),
    };

    host.addEventListener('click', ({ target }) => {
      const button = target.closest('button');
      if (button === null || button.disabled) return;
      const { move, turn, variant, preset, stop: stopAt, level, order, lens } = button.dataset;
      if (lens !== undefined) openHood(lens === 'hood');
      if (move !== undefined) moves[move]();
      if (turn !== undefined) {
        Object.assign(state, { digits: state.digits + turn, shown: Infinity });
        render();
      }
      if (preset !== undefined) choose({ digits: preset, shown: Number(stopAt) });
      if (variant !== undefined) {
        chooseVariant(variant);
        choose({ digits: alternate(programs()), shown: Infinity });
      }
      if (level !== undefined) pickOrder({ level, digits: order ?? state.digits });
    });
    host.addEventListener('keydown', (event) => {
      const cell = event.target.closest('.cell');
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (cell === null || step === undefined) return;
      event.preventDefault();
      const isVertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
      const line = all('.cell', host).filter(({ dataset }) => (isVertical ? dataset.order === cell.dataset.order : dataset.level === cell.dataset.level));
      const next = line[line.indexOf(cell) + step];
      if (next === undefined) return;
      pickOrder({ level: next.dataset.level, digits: next.dataset.order });
      next.focus({ preventScroll: true });
    });
    /** Пальцем или мышью можно вести по таблице, не попадая точно в узкие клетки. */
    one('.orders-grid', host).addEventListener('pointermove', (event) => {
      if (event.buttons === 0) return;
      const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest('.cell');
      if (cell && host.contains(cell) && cell.getAttribute('aria-pressed') !== 'true') pickOrder({ level: cell.dataset.level, digits: cell.dataset.order });
    });

    /** Объяснение под абзацем просит показать именно этот шаг и сразу открыть капот. */
    host.addEventListener('lab:show', ({ detail: { variant, level, digits, shown } }) => {
      chooseVariant(variant);
      state.isHoodOpen = true;
      choose({ level, digits, shown });
    });
    one('.page').addEventListener('hood:all', ({ detail: { isOpen } }) => openHood(isOpen));

    renderGrid();
    drawn = Infinity;
    render();
  }

  /* ---------- Объяснения под абзацами ---------- */

  /** Абзац, к которому относится объяснение: стоит прямо перед ним либо содержит его внутри пункта списка. */
  const paragraphOf = (details) => details.closest('li') ?? details.previousElementSibling;

  function mountHoods() {
    const notes = all('details.hood');
    const hint = document.createElement('aside');
    hint.className = 'hood-hint';
    hint.hidden = true;
    hint.setAttribute('aria-hidden', 'true');
    one('main').append(hint);
    let timer = null;

    /** Короткий ответ встаёт справа от абзаца. Если места мало, остаётся только раскрытие по нажатию. */
    function showHint(details, paragraph) {
      const area = one('main').getBoundingClientRect();
      const box = paragraph.getBoundingClientRect();
      const room = document.documentElement.clientWidth - box.right - 44;
      if (details.open || room < 220) return;
      hint.innerHTML = `<p>${one('.short', details).innerHTML}</p><small>Нажмите на абзац, чтобы раскрыть целиком</small>`;
      Object.assign(hint.style, { left: `${box.right - area.left + 26}px`, top: `${box.top - area.top - 10}px`, width: `${Math.min(room, 320)}px` });
      hint.hidden = false;
    }
    const hideHint = () => {
      clearTimeout(timer);
      hint.hidden = true;
    };

    for (const details of notes) {
      const paragraph = paragraphOf(details);
      paragraph.classList.add('has-hood');
      paragraph.addEventListener('pointerenter', ({ pointerType }) => {
        if (pointerType !== 'mouse') return;
        clearTimeout(timer);
        timer = setTimeout(() => showHint(details, paragraph), 140);
      });
      paragraph.addEventListener('pointerleave', hideHint);
      paragraph.addEventListener('click', ({ target }) => {
        const isTextSelected = !getSelection().isCollapsed;
        if (isTextSelected || target.closest('a, button, summary, .hood-body') !== null) return;
        details.open = !details.open;
      });
      details.addEventListener('toggle', () => {
        hideHint();
        paragraph.classList.toggle('is-open', details.open);
      });
    }

    for (const button of all('[data-goto]'))
      button.addEventListener('click', () => {
        const { goto, variant, level, digits, shown } = button.dataset;
        const lab = one(`#${goto}`);
        lab.dispatchEvent(new CustomEvent('lab:show', { detail: { variant, level, digits, shown: Number(shown) } }));
        lab.scrollIntoView({ block: 'start', behavior: isCalm() ? 'auto' : 'smooth' });
        one('[data-lens="hood"]', lab).focus({ preventScroll: true });
      });

    for (const button of all('.hood-all'))
      button.addEventListener('click', () => {
        const isOpen = notes.some((details) => !details.open);
        keepInPlace(button, () => {
          for (const details of notes) details.open = isOpen;
          one('.page').dispatchEvent(new CustomEvent('hood:all', { detail: { isOpen } }));
        });
        for (const each of all('.hood-all')) each.textContent = isOpen ? 'Спрятать всё' : 'Раскрыть всё сразу';
      });
  }

  /* ---------- Сбой посреди покупки ---------- */

  function mountCrash(host) {
    const writes = ['Списать 400 ₽', 'Занять место 7', 'Выписать билет', 'COMMIT'];
    const moments = ['до первой записи', 'после списания денег', 'после брони места', 'после выписки билета, но до COMMIT', 'после COMMIT'];
    const facts = [['Деньги', 'списаны', 'на карте'], ['Место 7', 'занято', 'свободно'], ['Билет', 'выписан', 'не выписан']];
    const without = ['Покупки не было.', 'Деньги списаны, а места и билета нет.', 'Деньги списаны, место занято, билета нет.', 'Покупка целиком на месте.', 'Покупка целиком на месте.'];
    const within = (moment) => (moment === 4 ? 'Покупка целиком на месте.' : moment === 0 ? 'Покупки не было.' : 'В журнале нет COMMIT, записи отменены. Покупки будто не было.');
    host.innerHTML = `
      <div class="cut"><ol>${writes.map((write) => `<li>${write}</li>`).join('')}</ol><div class="bolt" aria-hidden="true"></div></div>
      <label class="wide">Питание пропало <output></output><input type="range" min="0" max="4" value="1" step="1"></label>
      <div class="pair"></div>`;
    const panel = (title, done, verdict, isBroken) =>
      `<div class="after${isBroken ? ' broken' : ''}"><h3>${title}</h3><dl>${facts.map(([name, yes, no], index) => `<div class="${done > index ? 'on' : ''}"><dt>${name}</dt><dd>${done > index ? yes : no}</dd></div>`).join('')}</dl><p>${icon(isBroken ? 'broken' : 'ok')}<span>${verdict}</span></p></div>`;
    function render() {
      const moment = Number(one('input', host).value);
      one('output', host).textContent = moments[moment];
      all('.cut li', host).forEach((item, index) => item.classList.toggle('done', index < moment));
      one('.bolt', host).style.left = `${moment * 25}%`;
      one('.pair', host).innerHTML = panel('Без транзакции', Math.min(moment, 3), without[moment], moment === 1 || moment === 2) + panel('С транзакцией', moment === 4 ? 3 : 0, within(moment), false);
    }
    one('input', host).addEventListener('input', render);
    render();
  }

  /* ---------- Защита от потери данных ---------- */

  function mountDurability(host) {
    const shields = [
      { id: 'disk', name: 'Журнал на диске', partly: '' },
      { id: 'sync', name: 'Синхронная реплика', partly: '' },
      { id: 'late', name: 'Реплика с отставанием', partly: 'пропадут последние записи' },
      { id: 'backup', name: 'Старая резервная копия', partly: 'пропадёт всё, что новее копии' },
    ];
    const threats = [
      { name: 'База упала и перезапустилась', full: ['disk', 'sync'], partly: ['late', 'backup'] },
      { name: 'Сгорел сервер', full: ['sync'], partly: ['late', 'backup'] },
      { name: 'Свет погас во всём дата-центре', note: 'Реплики стоят рядом и держат данные в памяти.', full: ['disk'], partly: ['backup'] },
      { name: 'Диск незаметно портит данные', note: 'Порча попадает и в журнал, и в реплики.', full: [], partly: ['backup'] },
    ];
    const chosen = new Set(['disk']);
    host.innerHTML = `<div class="pick" role="group" aria-label="Способы хранения">${shields.map(({ id, name }) => `<button type="button" data-shield="${id}">${name}</button>`).join('')}</div><ul class="threats"></ul>`;
    const fate = ({ full, partly }) => {
      if (full.some((id) => chosen.has(id))) return { kind: 'ok', text: 'данные целы' };
      const partial = shields.find(({ id }) => partly.includes(id) && chosen.has(id));
      return partial === undefined ? { kind: 'broken', text: 'данные потеряны' } : { kind: 'waited', text: partial.partly };
    };
    function render() {
      for (const button of all('[data-shield]', host)) button.setAttribute('aria-pressed', String(chosen.has(button.dataset.shield)));
      one('.threats', host).innerHTML = threats
        .map((threat) => {
          const { kind, text } = fate(threat);
          return `<li><div><strong>${threat.name}</strong>${threat.note === undefined ? '' : `<small>${threat.note}</small>`}</div><span class="fate ${kind}">${icon(kind === 'waited' ? 'aborted' : kind)}${text}</span></li>`;
        })
        .join('');
    }
    host.addEventListener('click', ({ target }) => {
      const id = target.closest('[data-shield]')?.dataset.shield;
      if (id === undefined) return;
      if (!chosen.delete(id)) chosen.add(id);
      render();
    });
    render();
  }

  /* ---------- Один билет — четыре места ---------- */

  function mountObjects(host) {
    /** Сколько из четырёх мест уже изменилось и пришли ли изменения вместе. */
    const scenes = {
      before: { done: 0, isTogether: true, verdict: 'Вера покупает билет на место 7.' },
      whole: { done: 4, isTogether: true, verdict: 'Все четыре места изменились вместе. Половины не увидит никто.' },
      torn: { done: 2, isTogether: false, verdict: 'Билет записан и посчитан, но в списке зала и в кабинете Веры его нет.' },
    };
    host.innerHTML = `<div class="pick"><button type="button" data-scene="whole">Продать в транзакции</button><button type="button" data-scene="torn">Продать без транзакции и оборвать связь</button></div><div class="places"></div><p class="verdict"></p>`;
    function show(name) {
      const { done, isTogether, verdict } = scenes[name];
      const isTorn = name === 'torn';
      const added = (index, text) => (index < done ? `<p class="new" style="--turn:${isTogether ? 0 : index}">${text}</p>` : '');
      const missing = isTorn ? '<p class="missing">места 7 нет</p>' : '';
      const place = (title, content) => `<div><h3>${title}</h3>${content}</div>`;
      one('.places', host).innerHTML = [
        place('Таблица билетов', `<p>5, Аня</p><p>6, Борис</p>${added(0, '7, Вера')}`),
        place('Счётчик проданных', done > 1 ? `<p class="number new" style="--turn:${isTogether ? 0 : 1}">3</p>` : '<p class="number">2</p>'),
        place('Индекс: сеанс 19:00', `<p>место 5</p><p>место 6</p>${added(2, 'место 7')}${missing}`),
        place('Индекс: покупатель Вера', done > 3 ? added(3, 'место 7') : isTorn ? missing : '<p>пусто</p>'),
      ].join('');
      for (const button of all('[data-scene]', host)) button.setAttribute('aria-pressed', String(button.dataset.scene === name));
      one('.verdict', host).className = `verdict${isTorn ? ' broken' : ''}`;
      one('.verdict', host).innerHTML = `${name === 'before' ? '' : icon(isTorn ? 'broken' : 'ok')}<span>${verdict}</span>`;
    }
    host.addEventListener('click', ({ target }) => {
      const name = target.closest('[data-scene]')?.dataset.scene;
      if (name !== undefined) show(name);
    });
    show('before');
  }

  /* ---------- Карточки с вопросами: «Повторить или нет?» и итоговая проверка ---------- */

  function mountQuestions(host, { questions, sum }) {
    const given = new Map();
    host.innerHTML = `<ol class="questions">${questions.map(({ text, options }, index) => `<li data-question="${index}"><p>${text}</p><div class="pick">${options.map((option, choice) => `<button type="button" data-choice="${choice}">${option}</button>`).join('')}</div><p class="why" aria-live="polite" hidden></p></li>`).join('')}</ol><p class="sum" hidden></p>`;
    host.addEventListener('click', ({ target }) => {
      const button = target.closest('[data-choice]');
      if (button === null) return;
      const item = button.closest('[data-question]');
      const { right, why } = questions[item.dataset.question];
      const choice = Number(button.dataset.choice);
      if (!given.has(item)) given.set(item, choice === right);
      all('[data-choice]', item).forEach((each, index) => {
        each.classList.toggle('right', index === right);
        each.classList.toggle('wrong', index === choice && choice !== right);
      });
      const note = one('.why', item);
      note.hidden = false;
      note.innerHTML = `<strong>${choice === right ? 'Верно.' : 'Нет.'}</strong> ${why}`;
      if (given.size < questions.length) return;
      const score = [...given.values()].filter(Boolean).length;
      one('.sum', host).hidden = false;
      one('.sum', host).textContent = sum(score, questions.length);
    });
  }

  const RETRY_OPTIONS = ['Повторить', 'Осторожно', 'Не повторять'];
  const RETRY = [
    { text: 'База прервала транзакцию из-за взаимной блокировки.', right: 0, why: 'Ошибка временная. Во второй раз соперника, скорее всего, уже не будет.' },
    { text: 'Нарушено ограничение: такой логин уже занят.', right: 2, why: 'Ошибка постоянная. Сколько ни повторяй, логин останется занят.' },
    { text: 'Связь оборвалась сразу после COMMIT, ответа нет.', right: 1, why: 'Транзакция могла зафиксироваться. Без защиты от дублей повтор спишет деньги дважды.' },
    { text: 'База перегружена и не успевает отвечать.', right: 1, why: 'Повторы добавят нагрузки. Нужны предел числа попыток и растущие паузы между ними.' },
    { text: 'Транзакция откатилась, но письмо с билетом уже ушло.', right: 1, why: 'Откат отменяет только записи в базе. При повторе уйдёт второе письмо.' },
    { text: 'После снимка строку изменил кто-то другой, база вернула ошибку сериализации.', right: 0, why: 'Повторённая транзакция возьмёт свежий снимок и увидит чужое изменение.' },
  ].map((question) => ({ ...question, options: RETRY_OPTIONS }));

  const QUIZ = [
    { text: 'Ночной отчёт идёт сорок минут. За это время один заказ перешёл из «новых» в «оплаченные» и попал в обе суммы.', options: ['Асимметрия чтения', 'Грязное чтение', 'Потерянное обновление', 'Фантом'], right: 0, why: 'Оба числа зафиксированы, но относятся к разным моментам. Помогает изоляция снимков.' },
    { text: 'Два модератора открыли один JSON с настройками, и каждый добавил своё поле. Сохранилось только второе.', options: ['Грязная запись', 'Потерянное обновление', 'Асимметрия записи', 'Взаимная блокировка'], right: 1, why: 'Каждый прочитал документ, изменил и записал целиком. Помогут замок, сравнение версии или изменение одного поля силами базы.' },
    { text: 'Скидку 90 % записали и через секунду откатили. Один заказ всё равно оформлен с ней.', options: ['Потерянное обновление', 'Асимметрия чтения', 'Грязное чтение', 'Фантом'], right: 2, why: 'Заказ увидел незафиксированное значение. Достаточно Read committed.' },
    { text: 'Общий запас двух складов не должен стать меньше нуля. Списали с обоих одновременно, каждый раз сверившись с суммой. Вышло минус пять.', options: ['Потерянное обновление', 'Асимметрия записи', 'Грязная запись', 'Асимметрия чтения'], right: 1, why: 'Изменены разные строки, а правило у них общее. Нужны замки на обе строки или сериализуемость.' },
    { text: 'Промокод одноразовый. Перед скидкой код ищет запись о том, что его уже применили. Два запроса применили его одновременно.', options: ['Грязное чтение', 'Грязная запись', 'Асимметрия чтения', 'Фантом'], right: 3, why: 'Проверяли отсутствие строки, и запирать было нечего. Лучшая защита здесь — ограничение уникальности.' },
    { text: 'Две службы одновременно обновили карточку клиента, каждая адрес и телефон. Адрес остался от одной, телефон от другой.', options: ['Грязная запись', 'Асимметрия записи', 'Фантом', 'Грязное чтение'], right: 0, why: 'Записи двух транзакций перемешались. Помогает замок на строке до конца транзакции, он есть почти в любой базе.' },
    { text: 'PostgreSQL, уровень Repeatable read. Две транзакции прочитали баланс 100, и каждая записывает новый. Что получит вторая?', options: ['Её запись молча сотрёт первую', 'База сама сложит изменения', 'Ошибку сериализации', 'Ничего, она прочитает баланс заново'], right: 2, why: 'Вторая ждёт замок, а после фиксации первой база её прерывает. Повторить должно приложение.' },
    { text: '<code>SELECT … FOR UPDATE</code> не нашёл ни одной строки. Что он запер в PostgreSQL?', options: ['Ничего', 'Всю таблицу', 'Условие поиска', 'Место для новой строки'], right: 0, why: 'Запираются найденные строки, а их нет. Поэтому от фантома такой запрос не спасает.' },
  ];

  /* ---------- Версии строк и снимок ---------- */

  function mountVersions(host) {
    const transactions = [
      { id: 12, start: 2, end: 12, state: 'committed', what: 'завела кассу и сейф' },
      { id: 25, start: 24, end: 46, state: 'committed', what: 'касса → сейф, 1 000 ₽' },
      { id: 28, start: 52, end: 64, state: 'aborted', what: 'касса → сейф, 2 000 ₽, прервана' },
      { id: 34, start: 71, end: 88, state: 'committed', what: 'сейф → касса, 500 ₽' },
    ];
    const history = (amounts) => [
      { value: amounts[0], createdBy: 12, deletedBy: 25 },
      { value: amounts[1], createdBy: 25, deletedBy: 34 },
      { value: amounts[2], createdBy: 28, deletedBy: null },
      { value: amounts[3], createdBy: 34, deletedBy: null },
    ];
    const rows = { 'В кассе': history([6000, 5000, 3000, 5500]), 'В сейфе': history([4000, 5000, 7000, 4500]) };
    const reasons = {
      visible: () => 'её вы и видите',
      notCommitted: ({ createdBy }) => `${createdBy} ещё не зафиксировала`,
      notStarted: () => 'появится позже',
      aborted: ({ createdBy }) => `${createdBy} прервана, не видна никому`,
      replaced: ({ deletedBy }) => `уже заменена транзакцией ${deletedBy}`,
    };
    host.innerHTML = `
      <div class="timeline"><div class="beam"><span>начало вашей транзакции</span></div>${transactions.map(({ id, start, end, state, what }) => `<div class="run ${state}"><span style="left:min(${start}%, 100% - ${Math.round((what.length + 3) * 7.7)}px)"><b>${id}</b> ${what}</span><i style="left:${start}%;width:${end - start}%"></i></div>`).join('')}</div>
      <label class="wide"><span class="sr">Момент начала вашей транзакции</span><input type="range" min="13" max="100" value="36"></label>
      <div class="pair versions"></div>
      <p class="verdict"></p>`;
    function render() {
      const moment = Number(one('input', host).value);
      one('.beam', host).style.left = `${moment}%`;
      one('.beam', host).classList.toggle('flip', moment > 55);
      const seen = Object.fromEntries(Object.entries(rows).map(([name, versions]) => [name, Model.versionsAt({ transactions, versions }, moment)]));
      one('.versions', host).innerHTML = Object.entries(seen)
        .map(([name, versions]) => `<div><h3>${name}</h3><ul>${versions.map((version) => `<li class="${version.why}"><b>${decimal(version.value)} ₽</b><span>создала ${version.createdBy}${version.deletedBy === null ? '' : `, заменила ${version.deletedBy}`}</span><em>${reasons[version.why](version)}</em></li>`).join('')}</ul></div>`)
        .join('');
      const [till, safe] = Object.values(seen).map((versions) => versions.find(({ why }) => why === 'visible').value);
      one('.verdict', host).innerHTML = `${icon('ok')}<span>Вы видите ${decimal(till)} + ${decimal(safe)} = ${decimal(till + safe)} ₽</span>`;
    }
    one('input', host).addEventListener('input', render);
    render();
  }

  /* ---------- Внутри базы: плёнка времени, работающие, цены, снимок и журнал ---------- */

  const FATES = {
    committed: { sign: 'ok', word: 'зафиксирована' },
    aborted: { sign: 'broken', word: 'прервана' },
    lost: { sign: 'broken', word: 'записи нет' },
    running: { sign: 'clock', word: 'на снимке, ещё работает' },
    later: { sign: 'clock', word: 'началась после снимка' },
  };
  const rubles = (value) => `${value}\u00a0₽`;
  /** Знак рубля не отрывается от числа при переносе. */
  const glued = (text) => text.replace(/(\d) ₽/g, '$1\u00a0₽');
  const animate = (node, frames, options) => { if (!isCalm()) node.animate(frames, options); };
  /** Проверка цены идёт по порядку: провод дотягивается до ответа, номер получает отметку, потом выносится решение. */
  const wireAt = ({ order, fact }) => order * 550 + fact * 330;
  const [WIRE_MS, VERDICT_MS] = [380, 760];

  /** Номерок транзакции. key помогает узнать его после перерисовки, from говорит, откуда прилетает новая копия. */
  const tag = (xid, { key, from, wait = 0 } = {}) => `<b class="no" data-xid="${xid}"${key === undefined ? '' : ` data-key="${key}" data-wait="${wait}"`}${from === undefined ? '' : ` data-from="${from}"`}>${xid}</b>`;
  /** Сам номерок: он один и ездит со счётчика к работающим, а от них в журнал. */
  const own = (xid) => tag(xid, { key: `tx-${xid}` });

  /** Команды на кадрах транзакции: первая меняет цену, последняя заканчивает. В узком кадре остаются номер и значок. */
  function commandsOf({ xid, from, end }, events) {
    const change = `<code class="if-wide">${xid === 100 ? 'INSERT' : 'UPDATE'} ${events[from - 1].value}</code>`;
    if (end === null) return `${change}<span class="last rolling"><span class="if-wide">идёт</span></span>`;
    const { word, sign } = { committed: { word: 'COMMIT', sign: 'ok' }, aborted: { word: 'ROLLBACK', sign: 'broken' }, lost: { word: 'сбой', sign: 'bolt' } }[end];
    return `${change}<span class="last"><code class="if-wide">${word}</code>${icon(sign)}</span>`;
  }

  /** Плёнка: время идёт слева направо, кадр — одно событие. Сверху те, кто меняет цену, снизу SELECT. */
  function filmStrip({ events, frames, lanes, answers }) {
    const { runs, selects } = Reader.film(events);
    const place = ({ from, to }, row) => `style="--from:${from};--to:${to};--row:${row}"`;
    /** Ждущая замок транзакция идёт одновременно с первой, поэтому ей нужна своя дорожка. */
    const isWaiting = (run) => runs.some((other) => other.xid < run.xid && other.to >= run.from);
    const bottom = runs.some(isWaiting) ? 3 : 2;
    const names = lanes.map((name, index) => `<span class="film-lane t${index + 1}" style="--row:${index === 0 ? 1 : bottom}">${name}</span>`);
    const times = events.map(({ time }, index) => `<time class="${index === events.length - 1 ? 'now-time' : ''}" ${place({ from: index + 1, to: index + 1 }, 0)}>${time}</time>`);
    const takes = runs.map((run) => `<div class="take" data-xid="${run.xid}" data-key="take-${run.xid}" ${place(run, isWaiting(run) ? 2 : 1)}><div>${tag(run.xid)}${commandsOf(run, events)}</div></div>`);
    const peeks = selects.map((select, index) => `<div class="peek" data-key="peek-${select.from}" ${place(select, bottom)}><div${answers[index] === undefined ? '' : ' class="answered"'}>${icon('shot')}<code class="${answers[index] === undefined ? 'if-room' : 'if-wide'}">SELECT</code>${answers[index] === undefined ? '' : `<b class="last" data-key="film-answer-${select.from}" data-wait="900">${rubles(answers[index])}</b>`}</div></div>`);
    return `<div class="film" style="--n:${frames};--lanes:${bottom}">${[...names, ...times, ...takes, ...peeks].join('')}</div>`;
  }

  /** Кто работает прямо сейчас и какой номер выдадут следующим. */
  const nowBoard = ({ running, next }) => `
    <div class="now">
      <p class="part-name">${running.length === 0 ? 'Никто не работает' : 'Сейчас работает'}</p>
      ${running.map(own).join('')}
      <p class="counter">следующий<span class="roomy"> номер</span> ${own(next)}</p>
    </div>`;

  /** Цена и номера, которыми она подписана. Отметки и решение появляются, когда SELECT её проверил. isNew — проверил только что. */
  function slip({ version, index, verdict, order, isNew, words }) {
    const decided = wireAt({ order, fact: 0 }) + VERDICT_MS;
    const badge = (learned, fact) => (learned == null ? '' : `<i class="badge ${learned.fate}" data-key="badge-${index}-${fact}" data-wait="${wireAt({ order, fact }) + WIRE_MS}">${icon(FATES[learned.fate].sign)}<span class="sr">${FATES[learned.fate].word}</span></i>`);
    const line = ({ fact, word, xid, learned }) => `<p class="fact" data-fact="${fact}" data-key="fact-${index}-${fact}" data-wait="420">${word} ${tag(xid, { key: `slip-${index}-${fact}-${xid}`, from: `tx-${xid}`, wait: 680 + fact * 160 })}${badge(learned, fact)}</p>`;
    const { value, createdBy, replacedBy } = version;
    return `
      <div class="slip ${verdict?.why ?? ''}" data-version="${index}" data-key="slip-${index}" data-wait="250" style="--hold:${verdict !== undefined && isNew ? decided : 0}ms">
        <p class="slip-price"><strong>${rubles(value)}</strong>${verdict === undefined ? '' : `<em data-key="verdict-${index}" data-wait="${decided}">${words[verdict.why]}</em>`}</p>
        <div class="slip-facts">${line({ fact: 0, word: 'создала', xid: createdBy, learned: verdict?.creator })}${replacedBy === null ? '' : line({ fact: 1, word: 'заменила', xid: replacedBy, learned: verdict?.replacer })}</div>
      </div>`;
  }
  /** known — сколько цен проверено раньше: их отметки уже на месте и заново не проявляются. */
  const slips = ({ versions, verdicts, known, words }) => `
    <div class="slips">
      <p class="part-name">Таблица цен</p>
      ${versions.length === 0 ? '<p class="nobody">цен пока нет</p>' : versions.map((version, index) => slip({ version, index, verdict: verdicts[index], order: Math.max(0, index - known), isNew: index >= known, words })).join('')}
    </div>`;

  /** Снимок — застывшая копия списка работающих и счётчика. Что бы ни случилось потом, он не меняется. */
  const shot = ({ running, next, name, wait }) => `
    <div class="shot" data-key="shot-${name}" data-wait="${wait}">
      <div class="shot-view">${running.length === 0 ? '<span>никто не работает</span>' : running.map((xid) => tag(xid, { key: `shot-${name}-${xid}`, from: `tx-${xid}`, wait: 160 })).join('')}<p class="shot-next">следующий ${tag(next)}</p></div>
      <p class="shot-name">${name}</p>
    </div>`;

  /** Журнал: кто чем закончил. missing — номера, о которых в нём ни слова, хотя SELECT их искал. */
  const ledger = ({ log, missing }) => `
    <div class="ledger">
      <p class="part-name">Журнал статусов</p>
      ${Object.keys(log).length === 0 ? '<p class="nobody">сюда запишут, кто чем закончил</p>' : ''}
      ${Object.entries(log).map(([xid, status]) => `<p class="entry ${status}" data-entry="${xid}">${own(Number(xid))}<span data-key="entry-${xid}" data-wait="520">${icon(FATES[status].sign)}${FATES[status].word}</span></p>`).join('')}
      ${missing.map((xid) => `<p class="entry lost" data-entry="${xid}" data-key="missing-${xid}">${tag(xid)}<span>${FATES.lost.word}</span></p>`).join('')}
    </div>`;

  /** Знакомые предметы переезжают на новое место, новые копии номерков прилетают от оригинала, остальное проявляется. */
  function redraw(booth, draw) {
    const rectsOf = () => new Map(all('[data-key]', booth).map((node) => [node.dataset.key, node.getBoundingClientRect()]));
    const before = rectsOf();
    draw();
    if (before.size === 0) return;
    const now = rectsOf();
    const easing = 'cubic-bezier(.45, 0, .2, 1)';
    for (const node of all('[data-key]', booth)) {
      const { key, from, wait = 0 } = node.dataset;
      const isKnown = before.has(key);
      /** Копия прилетает один раз, дальше она едет вместе со своей строкой. */
      if (isKnown && from !== undefined) continue;
      const origin = before.get(key) ?? now.get(from);
      const [x, y] = origin === undefined ? [0, 0] : [origin.left - now.get(key).left, origin.top - now.get(key).top];
      if (Math.hypot(x, y) > 2) {
        const [start, middle] = [`translate(${x}px, ${y}px)`, `translate(${x / 2}px, ${y / 2 - 12}px) scale(1.18)`];
        animate(node, [{ transform: start, opacity: isKnown ? 1 : 0 }, { transform: start, opacity: 1, offset: 0.02 }, { transform: middle, offset: 0.5 }, { transform: 'none' }], { duration: 640, delay: isKnown ? 0 : Number(wait), easing, fill: 'backwards' });
      } else if (!isKnown) {
        animate(node, [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: Number(wait), easing, fill: 'backwards' });
      }
    }
  }

  /** Где SELECT нашёл ответ о номере: на снимке, в его счётчике или в журнале. */
  function answerPlace(booth, { xid, fate }) {
    if (fate === 'later') return one('.shot-next', booth);
    if (fate === 'running') return one(`.shot-view > [data-xid="${xid}"]`, booth);
    return one(`[data-entry="${xid}"]`, booth);
  }

  /** Место предмета на рабочем столе без учёта анимации: номерок может быть ещё в полёте. */
  function placeOn(bench, node) {
    let [left, top] = [0, 0];
    for (let each = node; each !== bench; each = each.offsetParent) [left, top] = [left + each.offsetLeft, top + each.offsetTop];
    return { left, right: left + node.offsetWidth, middle: top + node.offsetHeight / 2 };
  }

  /** Провода от номеров на цене к месту, где о них нашёлся ответ. К журналу они идут за снимком: там этих номеров нет. */
  function drawWires(booth, { version, verdict, order, isFresh }) {
    const bench = one('.bench', booth);
    const card = one(`.slip[data-version="${version}"]`, booth);
    [verdict.creator, verdict.replacer].forEach((learned, fact) => {
      if (learned === null) return;
      const target = answerPlace(booth, learned);
      target.classList.add('found');
      const [from, to] = [one(`[data-fact="${fact}"]`, card), target].map((node) => placeOn(bench, node));
      const [x1, y1, x2, y2] = [placeOn(bench, card).right, from.middle, to.left - 5, to.middle];
      const bend = (x2 - x1) / 2;
      const layer = one(target.closest('.shot') === null ? '.wires.under' : '.wires.over', booth);
      layer.insertAdjacentHTML('beforeend', `<g data-xid="${learned.xid}"><path d="M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}"/><circle cx="${x1}" cy="${y1}" r="4"/><circle cx="${x2}" cy="${y2}" r="4"/></g>`);
      if (!isFresh) return;
      const [path, , plug] = layer.lastElementChild.children;
      const length = path.getTotalLength();
      const timing = { delay: wireAt({ order, fact }), fill: 'backwards', easing: 'ease-out' };
      animate(path, [{ strokeDasharray: length, strokeDashoffset: length }, { strokeDasharray: length, strokeDashoffset: 0 }], { duration: WIRE_MS, ...timing });
      animate(layer.lastElementChild, [{ opacity: 0 }, { opacity: 1 }], { duration: 60, ...timing });
      animate(plug, [{ opacity: 0 }, { opacity: 0, offset: 0.9 }, { opacity: 1 }], { duration: WIRE_MS, ...timing });
    });
  }

  /* ---------- Рассказ по шагам: рамка сцены, субтитр, кнопки и развилка ---------- */

  /** Рамка: место для рисунка, вспышка поверх него и субтитр с кнопками. */
  function sceneFrame(booth) {
    booth.innerHTML = `
      <div class="scene-box"><div class="scene"></div><span class="flash" aria-hidden="true"></span></div>
      <div class="subtitle"><div class="subtitle-text" aria-live="polite"></div><div class="subtitle-moves"></div></div>`;

    /** Субтитр: что сейчас случилось и что можно нажать. Фокус остаётся на кнопках, чтобы идти дальше с клавиатуры. */
    function say({ time, title, text, moves }) {
      const hadFocus = one('.subtitle', booth).contains(document.activeElement);
      one('.subtitle-text', booth).innerHTML = glued(`<p class="subtitle-name">${time === undefined ? '' : `<time>${time}</time> `}${title}</p><p>${text}</p>`);
      one('.subtitle-moves', booth).innerHTML = glued(moves);
      if (hadFocus) one('.subtitle-moves [data-main]', booth).focus({ preventScroll: true });
    }

    /** Вспышка фотоаппарата или темнота, когда выключилось питание. */
    function blink({ color, frames, duration, delay = 0 }) {
      const veil = one('.flash', booth);
      veil.style.background = color;
      animate(veil, frames.map((opacity) => ({ opacity })), { duration, delay, easing: 'ease-out' });
    }
    return { say, blink };
  }

  const guessButton = (label, index, look = '') => `<button type="button" class="guess${look}" data-guess="${index}"${index === 0 ? ' data-main' : ''}>${label}</button>`;

  /**
   * Одна кнопка — одно событие, а после последнего шага развилка: читатель выбирает случай и сначала сам говорит, чем он кончится.
   * steps — title, text, next (надпись на кнопке), by (чья она) и time. cases — id, name, title, question, answers (кнопки ответов),
   * right (номер верного), verdict (заголовок после ответа), lesson, summary (итог на карточке) и time.
   * drawStep и drawCase рисуют сцену, onStep и onCase добавляют к ней вспышку, если она нужна.
   */
  function playTale(booth, { say, steps, cases, fork, drawStep, drawCase, onStep = () => {}, onCase = () => {} }) {
    const FORK = steps.length;
    /** step — шаг рассказа, FORK — развилка. solved — случаи, где ответ уже известен. choiceFrom — с какого момента ответ засчитывается. */
    const state = { step: 0, chosen: null, guess: null, solved: new Set(), choiceFrom: 0 };

    const mainButton = ({ act, label, by }) => `<button type="button" class="push ${by}" data-act="${act}" data-main>${label}</button>`;
    const rewind = () => (state.step === 0 ? '' : `<button type="button" class="btn icon" data-act="start" aria-label="К началу">${icon('start')}</button><button type="button" class="btn icon" data-act="back" aria-label="Шаг назад">${icon('back')}</button>`);
    function sayStep() {
      const { time, title, text, next, by } = steps[state.step];
      say({ time, title, text, moves: `${rewind()}${mainButton({ act: 'next', label: next, by })}` });
    }
    function sayFork() {
      const { title, text } = state.solved.size === cases.length ? fork.over : fork;
      const cards = cases.map(({ id, name, summary }, index) => `<button type="button" class="ending" data-ending="${id}"${index === 0 ? ' data-main' : ''}><b>${name}</b><span>${state.solved.has(id) ? summary : ''}</span></button>`).join('');
      say({ title, text, moves: `${rewind()}<div class="endings" style="--cases:${cases.length}">${cards}</div>` });
    }
    function sayCase() {
      const { time, title, question, answers, right, verdict, lesson } = state.chosen;
      if (state.guess === null) say({ time, title, text: question, moves: `${rewind()}${answers}` });
      else say({ time, title: verdict(state.guess === right), text: lesson, moves: `${rewind()}${mainButton({ act: 'fork', label: fork.back, by: 'two' })}` });
    }

    function render() {
      state.choiceFrom = performance.now() + 400;
      booth.dataset.at = state.chosen !== null ? 'ending' : state.step === FORK ? 'fork' : 'step';
      if (state.chosen !== null) {
        drawCase({ id: state.chosen.id, isAnswered: state.guess !== null });
        sayCase();
        return;
      }
      drawStep(Math.min(state.step, FORK - 1));
      if (state.step === FORK) sayFork();
      else sayStep();
    }
    function go(change) {
      Object.assign(state, { chosen: null, guess: null }, change);
      render();
    }

    const ACTS = {
      next() {
        go({ step: state.step + 1 });
        onStep(state.step);
      },
      back: () => go({ step: state.chosen === null ? state.step - 1 : FORK }),
      start: () => go({ step: 0 }),
      fork: () => go({ step: FORK }),
    };
    function choose(id) {
      go({ chosen: cases.find((each) => each.id === id) });
      onCase(id);
    }
    function guess(index) {
      state.solved.add(state.chosen.id);
      state.guess = index;
      render();
    }

    booth.addEventListener('click', ({ target }) => {
      const button = target.closest('button');
      if (button === null) return;
      const { act, ending, guess: answer } = button.dataset;
      if (act !== undefined) ACTS[act]();
      /** Второй щелчок быстрого двойного нажатия не должен отвечать за читателя. */
      if (performance.now() < state.choiceFrom) return;
      if (ending !== undefined) choose(ending);
      if (answer !== undefined) guess(Number(answer));
    });
    render();
  }

  /**
   * Сцена целиком. events — что уже случилось, shotName — подпись снимка, если он сделан, verdicts — решения SELECT,
   * known — сколько из них было раньше, wired — цена, к которой тянутся провода.
   */
  function boothScene(booth, words) {
    const { say, blink } = sceneFrame(booth);
    let wires = null;
    const wire = (isFresh) => {
      all('.wires', booth).forEach((layer) => { layer.innerHTML = ''; });
      if (wires !== null) drawWires(booth, { ...wires, isFresh });
    };
    onResize(booth, () => wire(false));

    function show({ events, film, hasBoard, shotName, shotWait, verdicts, known, wired, missing }) {
      const base = Reader.replay(events);
      const bench = `
        <div class="bench">
          <svg class="wires under" aria-hidden="true"></svg>
          ${slips({ versions: base.versions, verdicts, known, words })}
          <div class="shot-place">${shotName === null ? '' : shot({ ...base.snapshot, name: shotName, wait: shotWait })}</div>
          ${ledger({ log: base.log, missing })}
          <svg class="wires over" aria-hidden="true"></svg>
        </div>`;
      redraw(booth, () => { one('.scene', booth).innerHTML = `${film}${hasBoard ? nowBoard(base) : ''}${bench}`; });
      wires = wired === null ? null : { version: wired, verdict: verdicts[wired], order: Math.max(0, wired - known) };
      wire(true);
    }

    return { show, say, blink };
  }

  const guessButtons = (versions) => versions.map(({ value }, index) => guessButton(rubles(value), index)).join('');
  const heading = ({ isRight, value, who }) => (isRight ? `Верно, ${rubles(value)}` : `Нет, ${who} ${rubles(value)}`);

  /* ---------- История по шагам: от пустой базы до пяти концовок ---------- */

  function mountBooth(host) {
    const { STORY, ENDINGS } = Reader;
    const LANES = ['Администратор', 'Касса'];
    host.innerHTML = '<div class="booth"></div>';
    const booth = one('.booth', host);
    const { show, say, blink } = boothScene(booth, { visible: 'касса видит', early: 'рано', replaced: 'устарела', garbage: 'мусор' });

    const timeOf = (events, does) => events.findLast((event) => event.does === does)?.time;
    const verdictsOf = (events) => Reader.read(Reader.replay(events));
    const answerIndex = (events) => verdictsOf(events).findIndex(({ why }) => why === 'visible');
    const answerOf = (events) => Reader.replay(events).versions[answerIndex(events)].value;

    function drawStep(index) {
      const { events, hasShot, checked } = STORY[index];
      const film = filmStrip({ events, frames: 6, lanes: LANES, answers: checked === 2 ? [answerOf(events)] : [] });
      show({ events, film, hasBoard: true, shotName: hasShot ? `снимок в ${timeOf(events, 'select')}` : null, shotWait: 0, verdicts: hasShot ? verdictsOf(events).slice(0, checked) : [], known: checked - 1, wired: checked === 0 ? null : checked - 1, missing: [] });
    }
    function drawCase({ id, isAnswered }) {
      const { events } = ENDINGS.find((ending) => ending.id === id);
      const isSameSelect = events.at(-1).does === 'look';
      const before = isSameSelect ? [] : [answerOf(STORY.at(-1).events)];
      const film = filmStrip({ events, frames: Math.max(6, events.length), lanes: LANES, answers: isAnswered ? [...before, answerOf(events)] : before });
      const lost = id === 'crash' && isAnswered ? [101] : [];
      show({ events, film, hasBoard: true, shotName: `снимок в ${timeOf(events, 'select')}`, shotWait: 720, verdicts: isAnswered ? verdictsOf(events) : [], known: 0, wired: isAnswered ? answerIndex(events) : null, missing: lost });
    }
    /** Следующее событие устраивает администратор, если оно меняет цену или заканчивает его транзакцию. */
    const isWriterNext = (index) => STORY[index + 1]?.events.length > STORY[index].events.length && STORY[index + 1].events.at(-1).does !== 'select';

    playTale(booth, {
      say, drawStep, drawCase,
      steps: STORY.map(({ events, title, text, next }, index) => ({ time: events.at(-1)?.time, title, text, next, by: isWriterNext(index) ? 'one' : 'two' })),
      cases: ENDINGS.map(({ id, name, events, title, question, lesson }) => ({
        id, name, title, question, lesson,
        time: events.at(-1).time,
        answers: guessButtons(Reader.replay(events).versions),
        right: answerIndex(events),
        verdict: (isRight) => heading({ isRight, value: answerOf(events), who: 'касса увидит' }),
        summary: `увидит ${rubles(answerOf(events))}`,
      })),
      fork: {
        title: 'Чем закончит 101?',
        text: 'Выберите, что случится дальше. Касса спросит цену ещё раз, а вы скажете, что она увидит.',
        over: { title: 'Вы прошли все концовки', text: 'Правило везде одно: <strong>сначала снимок, потом журнал</strong>. Целиком оно ниже.' },
        back: 'К концовкам',
      },
      onStep(step) {
        if (STORY[step]?.hasShot && !STORY[step - 1].hasShot) blink({ color: '#fff', frames: [0.5, 0], duration: 420 });
      },
      onCase(id) {
        const { events } = ENDINGS.find((ending) => ending.id === id);
        if (id === 'crash') blink({ color: '#000', frames: [0, 1, 1, 0], duration: 1100 });
        else if (events.at(-1).does === 'select') blink({ color: '#fff', frames: [0.5, 0], duration: 420, delay: 720 });
      },
    });
  }

  /* ---------- Раунды: за SELECT отвечает читатель ---------- */

  function mountRounds(host) {
    const deck = Reader.rounds(Math.random);
    const state = { events: [], guess: null, streak: 0 };
    host.innerHTML = '<div class="booth duel"></div>';
    const booth = one('.booth', host);
    const { show, say } = boothScene(booth, { visible: 'вернуть её', early: 'рано', replaced: 'устарела', garbage: 'мусор' });

    function render() {
      const { events, guess } = state;
      const base = Reader.replay(events);
      const verdicts = Reader.read(base);
      const right = verdicts.findIndex(({ why }) => why === 'visible');
      const isAnswered = guess !== null;
      const film = isAnswered
        ? filmStrip({ events, frames: events.length, lanes: ['Меняют цену', 'Вы'], answers: [base.versions[right].value] })
        : '<div class="film closed"><p>После ответа плёнка покажет, как всё было</p></div>';
      show({ events, film, hasBoard: false, shotName: 'ваш снимок', shotWait: 0, verdicts: isAnswered ? verdicts : [], known: 0, wired: isAnswered ? right : null, missing: base.versions.map(({ createdBy }) => createdBy).filter((xid) => base.log[xid] === undefined) });
      if (!isAnswered) say({ title: 'Какую цену вернёте кассе?', text: 'Начните со старой цены. Каждый номер ищите сначала на снимке, потом в журнале.', moves: guessButtons(base.versions) });
      else say({ title: heading({ isRight: guess === right, value: base.versions[right].value, who: 'верный ответ' }), text: Reader.explain(events), moves: `${state.streak > 1 ? `<p class="streak">верно подряд: ${state.streak}</p>` : ''}<button type="button" class="push two" data-deal data-main>Ещё раунд</button>` });
    }
    function deal() {
      state.events = deck.next().value.map((event, index) => ({ time: `12:0${index}`, ...event }));
      state.guess = null;
      one('.scene', booth).innerHTML = '';
      render();
    }
    function answer(index) {
      const right = Reader.read(Reader.replay(state.events)).findIndex(({ why }) => why === 'visible');
      state.guess = index;
      state.streak = index === right ? state.streak + 1 : 0;
      render();
    }
    host.addEventListener('click', ({ target }) => {
      const button = target.closest('button');
      if (button === null) return;
      if (button.dataset.deal !== undefined) deal();
      if (button.dataset.guess !== undefined) answer(Number(button.dataset.guess));
    });
    deal();
  }

  /* ---------- Двухфазная блокировка: две кассы и одна строка ---------- */

  const LOCK = { read: { word: 'на чтение', sign: 'eye' }, write: { word: 'на запись', sign: 'pen' } };
  const DESK_STATE = { idle: 'ещё не начала', active: 'работает', waiting: 'ждёт', aborted: 'прервана', finished: 'закончила' };

  /** Висячий замок в цвет кассы: с глазом — на чтение, с карандашом — на запись. Просьба о замке нарисована пунктиром. */
  const padlock = ({ tx, mode, isAsked }) => `
    <div class="padlock ${mode}${isAsked ? ' asked' : ''}" data-key="${isAsked ? 'ask' : 'lock'}-${tx}">
      <svg viewBox="0 0 40 46" aria-hidden="true"><path class="shackle" d="M12 21v-8a8 8 0 0 1 16 0v8"/><rect class="case" x="3" y="20" width="34" height="24" rx="5"/><use href="#i-${LOCK[mode].sign}" x="11" y="23" width="18" height="18"/></svg>
      <span>${isAsked ? 'просит<br>' : '<span class="sr">замок </span>'}${LOCK[mode].word}</span>
    </div>`;
  const deskCard = ({ state, knows, wants, wrote }, tx) => `
    <div class="desk ${lane(tx)}" data-state="${state}">
      <p class="desk-name"><b>Касса ${tx + 1}</b><span>${DESK_STATE[state]}</span></p>
      ${knows === null ? '' : `<p data-key="knows-${tx}-${knows}">прочитала <b>${knows}</b></p>`}
      ${wants === null ? '' : `<p data-key="wants-${tx}">хочет записать <b>${wants}</b></p>`}
      ${wrote === null ? '' : `<p data-key="wrote-${tx}-${wrote}">записала <b>${wrote}</b></p>`}
      ${state === 'aborted' ? `<p data-key="again-${tx}">начнёт заново</p>` : ''}
    </div>`;
  const hook = ({ holds, asks }, tx) => `<div class="hook ${lane(tx)}${holds === null ? '' : ' held'}">${holds === null ? '' : padlock({ tx, mode: holds, isAsked: false })}${asks === null ? '' : padlock({ tx, mode: asks, isAsked: true })}</div>`;

  /** Что эти замки разрешают. Единственный читатель может сменить свой замок на замок на запись, двое мешают друг другу. */
  function permission(desks) {
    const writer = desks.findIndex(({ holds }) => holds === 'write');
    const readers = desks.flatMap(({ holds }, tx) => (holds === 'read' ? [tx] : []));
    if (writer !== -1) return `Заперта кассой ${writer + 1}: читать тоже нельзя`;
    if (readers.length === 2) return 'Читать можно всем, менять никому';
    if (readers.length === 1) return `Читать можно всем, менять только кассе ${readers[0] + 1}`;
    return 'Замков нет: можно и читать, и менять';
  }
  const lockedRow = ({ row, desks }) => {
    const writer = desks.findIndex(({ holds }) => holds === 'write');
    return `
      <div class="locked-row${writer === -1 ? '' : ` ${lane(writer)}`}">
        <p class="part-name">Строка в базе</p>
        <p class="stock"><strong data-key="stock-${row.draft ?? row.value}">${row.draft ?? row.value}</strong> пар<span>${row.draft === null ? '' : `было ${row.value}, COMMIT ещё не было`}</span></p>
        <p class="permission">${permission(desks)}</p>
      </div>`;
  };

  /** Плёнка: сверху, что делает касса, под этим — сколько висит её замок. Над первой кассой отмечены две фазы. */
  function lockFilm({ lanes, phases, frames }) {
    const place = ({ from, to }, row) => `style="--from:${from};--to:${to};--row:${row}"`;
    const deeds = {
      read: ({ value }) => `${icon('eye')}<b>${value}</b>`,
      write: ({ value }) => `${icon('pen')}<b>${value}</b>`,
      wait: () => `${icon('waited')}<span class="if-fits">ждёт</span>`,
      abort: () => `${icon('broken')}<span class="if-fits">прервана</span>`,
      commit: () => `${icon('ok')}<code class="if-fits">COMMIT</code>`,
    };
    const phase = (name, span, tone) => `<div class="phase ${tone}" data-key="phase-${tone}" ${place(span, 0)}>${name}</div>`;
    const marks = phases === null ? '' : `${phase('1-я фаза: берёт замки', phases.takes, 'takes')}${phases.releases === null ? '' : phase('2-я: снимает все', { from: phases.releases, to: frames }, 'releases')}`;
    const drawn = lanes.map(({ takes, bars }, tx) => {
      const row = tx * 2 + 1;
      const deed = (take) => `<div class="deed ${lane(tx)} ${take.kind}" data-key="deed-${tx}-${take.from}" ${place(take, row)}><div>${deeds[take.kind](take)}</div></div>`;
      const bar = ({ mode, from, to }) => `<div class="lock-bar ${lane(tx)} ${mode}" data-key="bar-${tx}-${from}" ${place({ from, to }, row + 1)}><div><span class="if-wide-bar">замок ${LOCK[mode].word}</span><span class="if-short-bar">${mode === 'read' ? 'чтение' : 'запись'}</span></div></div>`;
      const isReleasedAt = ({ kind, from }) => (kind === 'commit' || kind === 'abort') && bars.some(({ to }) => to === from - 1);
      const released = (take) => `<div class="released ${lane(tx)}" data-key="open-${tx}-${take.from}" ${place(take, row + 1)}><div>${icon('unlock')}<span class="if-fits">снят</span></div></div>`;
      return `<span class="film-lane t${tx + 1}" style="--row:${row}">Касса ${tx + 1}</span>${takes.map(deed).join('')}${bars.map(bar).join('')}${takes.filter(isReleasedAt).map(released).join('')}`;
    });
    return `<div class="film lock-film" style="--n:${frames}">${marks}${drawn.join('')}</div>`;
  }

  /** Кто кому мешает: от ждущей кассы тянется стрелка к чужому замку. Две встречные стрелки — это тупик. */
  function drawWaits(booth, desks) {
    const tug = one('.tug', booth);
    const arrow = ({ asks }, tx) => {
      if (asks === null || desks[1 - tx].holds === null) return '';
      const [from, to] = [`${desks[tx].holds === null ? 'ask' : 'lock'}-${tx}`, `lock-${1 - tx}`].map((key) => placeOn(tug, one(`[data-key="${key}"] svg`, tug).parentElement));
      const side = tx === 0 ? 1 : -1;
      const [x1, x2] = side === 1 ? [from.right, to.left] : [from.left, to.right];
      const y = from.middle - side * 13;
      return `<g class="${lane(tx)}"><path class="wait" d="M${x1} ${y}H${x2 - side * 4}"/><path class="tip" d="M${x2 - side * 11} ${y - 7}L${x2} ${y}L${x2 - side * 11} ${y + 7}"/><text x="${(x1 + x2) / 2}" y="${y - side * 9 + (side === 1 ? 0 : 5)}" text-anchor="middle">касса ${tx + 1} ждёт</text></g>`;
    };
    one('.waits', tug).innerHTML = desks.map(arrow).join('');
  }

  /** Снятый замок падает со строки: иначе его исчезновение легко не заметить. */
  function dropLocks(booth, held) {
    const tug = one('.tug', booth);
    const area = tug.getBoundingClientRect();
    for (const { key, html, tone, box } of held) {
      if (one(`[data-key="${key}"]`, tug) !== null) continue;
      tug.insertAdjacentHTML('beforeend', `<div class="fallen ${tone}" aria-hidden="true" style="left:${box.left - area.left}px;top:${box.top - area.top}px">${html}</div>`);
      const fallen = tug.lastElementChild;
      if (isCalm()) fallen.remove();
      else fallen.animate([{ opacity: 1 }, { transform: 'translateY(-10px) rotate(-8deg)', opacity: 1, offset: 0.3 }, { transform: 'translateY(46px) rotate(24deg)', opacity: 0 }], { duration: 720, easing: 'ease-in' }).finished.then(() => fallen.remove());
    }
  }

  function mountLocks(host) {
    const { STORY, CASES } = Locks;
    host.innerHTML = '<div class="booth lock-story"></div>';
    const booth = one('.booth', host);
    const { say } = sceneFrame(booth);
    let desks = [];

    function draw(view, frames) {
      const { row, desks: seated } = Locks.scene(view);
      desks = seated;
      const held = all('.padlock:not(.asked)', booth).map((node) => ({ key: node.dataset.key, html: node.innerHTML, tone: `padlock ${node.className} ${node.parentElement.classList.contains('one') ? 'one' : 'two'}`, box: node.getBoundingClientRect() }));
      redraw(booth, () => {
        one('.scene', booth).innerHTML = `
          ${lockFilm({ lanes: Locks.film(view), phases: Locks.phases(view), frames })}
          <div class="tug">
            <div class="desks">${desks.map(deskCard).join('')}</div>
            <div class="hooks">${desks.map(hook).join('')}</div>
            ${lockedRow({ row, desks })}
            <svg class="waits" aria-hidden="true"></svg>
          </div>`;
      });
      dropLocks(booth, held);
      drawWaits(booth, desks);
    }

    const answersOf = ({ options }) => options.map((option, index) => guessButton(option, index, option.length > 3 ? ' phrase' : '')).join('');
    playTale(booth, {
      say,
      steps: STORY,
      cases: CASES.map((each) => ({ ...each, answers: answersOf(each), verdict: (isRight) => `${isRight ? 'Верно' : 'Нет'}. ${each.options[each.right]}`, summary: each.options[each.right] })),
      fork: {
        title: 'А что, если…',
        text: 'Правило то же, а случай другой. Выберите и скажите сами, чем он кончится.',
        over: { title: 'Вы разобрали все случаи', text: 'Коротко: <strong>читать можно вместе, менять только одному, а снимают замки в самом конце.</strong>' },
        back: 'К другим случаям',
      },
      drawStep: (index) => draw(STORY[index].view, Locks.eventsIn('both')),
      drawCase({ id, isAnswered }) {
        const { asked, answered } = CASES.find((each) => each.id === id);
        draw(isAnswered ? answered : asked, Locks.eventsIn(asked.plot));
      },
    });
    onResize(booth, () => drawWaits(booth, desks));
  }

  /* ---------- Что запирает замок на условие ---------- */

  function mountRanges(host) {
    const halls = [1, 2, 3];
    const hours = [16, 17, 18, 19, 20, 21, 22];
    const asked = { hall: 2, from: 18, to: 20 };
    const isAsked = (hall, hour) => hall === asked.hall && hour >= asked.from && hour < asked.to;
    const locks = [
      { name: 'Само условие', covers: isAsked, text: 'Точно, но каждую новую бронь придётся сверять со всеми чужими условиями.' },
      { name: 'Индекс по залу', covers: (hall) => hall === asked.hall, text: 'Замок висит на записи индекса «зал 2», и весь зал заперт на весь вечер.' },
      { name: 'Индекс по времени', covers: (hall, hour) => hour >= asked.from && hour < asked.to, text: 'Замок висит на отрезке индекса с 18 до 20, и эти часы заперты во всех залах.' },
      { name: 'Индекса нет', covers: () => true, text: 'Повесить замок не на что, поэтому заперта вся таблица. Медленно, но безопасно.' },
    ];
    let chosen = 0;
    host.innerHTML = `
      <p>Транзакция спросила: есть ли брони зала 2 с 18 до 20? Какие новые брони теперь будут ждать?</p>
      <div class="pick" role="group" aria-label="На что вешать замок">${locks.map(({ name }, index) => `<button type="button" data-lock="${index}">${name}</button>`).join('')}</div>
      <div class="scroll" tabindex="0"><table class="ranges"><thead><tr><td></td>${hours.map((hour) => `<th scope="col">${hour}</th>`).join('')}</tr></thead><tbody></tbody></table></div>
      <p class="say"></p>
      <p class="legend"><span><i class="swatch need">${icon('waited')}</i>ждёт по делу</span><span><i class="swatch extra">${icon('waited')}</i>ждёт напрасно</span><span><i class="swatch"></i>проходит</span></p>`;
    function render() {
      const { covers, text } = locks[chosen];
      const kind = (hall, hour) => (isAsked(hall, hour) ? 'need' : covers(hall, hour) ? 'extra' : 'free');
      const wasted = halls.flatMap((hall) => hours.map((hour) => kind(hall, hour))).filter((each) => each === 'extra').length;
      all('[data-lock]', host).forEach((button, index) => button.setAttribute('aria-pressed', String(index === chosen)));
      one('tbody', host).innerHTML = halls.map((hall) => `<tr><th scope="row">Зал ${hall}</th>${hours.map((hour) => `<td class="${kind(hall, hour)}">${kind(hall, hour) === 'free' ? '' : icon('waited')}<span class="sr">${{ need: 'ждёт по делу', extra: 'ждёт напрасно', free: 'проходит' }[kind(hall, hour)]}</span></td>`).join('')}</tr>`).join('');
      one('.say', host).textContent = `${text} Напрасно запертых часов: ${wasted}.`;
    }
    host.addEventListener('click', ({ target }) => {
      const button = target.closest('[data-lock]');
      if (button === null) return;
      chosen = Number(button.dataset.lock);
      render();
    });
    render();
  }

  /* ---------- Один поток: команды по одной или процедура ---------- */

  const dial = ({ id, label, min, max, step, value }) => `<label>${label} <output data-of="${id}"></output><input type="range" data-dial="${id}" min="${min}" max="${max}" step="${step}" value="${value}"></label>`;
  const dialValue = (host, id) => Number(one(`[data-dial="${id}"]`, host).value);
  const show = (host, id, text) => { one(`[data-of="${id}"]`, host).textContent = text; };

  function mountSerial(host) {
    const WINDOW_MS = 12;
    host.innerHTML = `
      <div class="dials">${dial({ id: 'queries', label: 'Запросов в транзакции:', min: 1, max: 10, step: 1, value: 5 })}${dial({ id: 'trip', label: 'Сеть туда и обратно:', min: 0.1, max: 3, step: 0.1, value: 0.9 })}${dial({ id: 'work', label: 'Работа базы на запрос:', min: 0.05, max: 1, step: 0.05, value: 0.1 })}</div>
      <div class="threads"></div>
      <p class="legend"><span><i class="swatch line one"></i>работа над одной транзакцией</span><span><i class="swatch line two"></i>работа над следующей</span><span><i class="swatch plain"></i>поток ждёт сеть</span></p>`;
    const percent = (milliseconds) => `${((milliseconds / WINDOW_MS) * 100).toFixed(3)}%`;
    /** Полоса времени потока: рисунок двух соседних транзакций повторяется до конца окна. */
    function stripes(pieces) {
      let at = 0;
      const stops = pieces.map(([color, lasts]) => `${color} ${percent(at)} ${percent((at += lasts))}`);
      return `repeating-linear-gradient(90deg, ${stops.join(', ')})`;
    }
    function render() {
      const [queries, roundTripMs, workMs] = ['queries', 'trip', 'work'].map((id) => dialValue(host, id));
      const { interactive, procedure } = Model.serialThroughput({ queries, roundTripMs, workMs });
      const talk = (color) => Array.from({ length: queries }, () => [[color, workMs], ['var(--idle)', roundTripMs]]).flat();
      show(host, 'queries', queries);
      show(host, 'trip', `${decimal(roundTripMs, 1)} мс`);
      show(host, 'work', `${decimal(workMs, 2)} мс`);
      const thread = (title, background, perSecond) => `<div><div class="thread-head"><strong>${title}</strong><span><b>${decimal(perSecond)}</b> в секунду</span></div><div class="thread" style="background:${background}"></div></div>`;
      one('.threads', host).innerHTML = thread('Приложение шлёт команды по одной', stripes([...talk('var(--one)'), ...talk('var(--two)')]), interactive) + thread('Вся транзакция одной процедурой', stripes([['var(--one)', queries * workMs], ['var(--two)', queries * workMs]]), procedure) + `<p class="axis"><span>0 мс</span><span>${WINDOW_MS} мс работы потока</span></p>`;
    }
    host.addEventListener('input', render);
    render();
  }

  /* ---------- Линейный график с подсказкой ---------- */

  /** Рисует линии по реальной ширине блока и показывает значения под указателем. Подписи линий стоят у правого края. */
  function chart(host, describe) {
    const box = document.createElement('div');
    box.className = 'chart';
    host.append(box);
    const HEIGHT = 270;
    const pad = { left: 58, right: 14, top: 16, bottom: 34 };
    let pointer = null;
    function draw() {
      const { series, xs, xTicks, yTicks, xTitle, formatX, formatY, label } = describe();
      const width = box.clientWidth;
      if (width === 0) return;
      const [low, high] = [xs[0], xs.at(-1)];
      const top = yTicks.at(-1);
      const px = (x) => pad.left + ((x - low) / (high - low)) * (width - pad.left - pad.right);
      const py = (y) => HEIGHT - pad.bottom - (y / top) * (HEIGHT - pad.top - pad.bottom);
      const nearest = pointer === null ? null : xs.reduce((best, x) => (Math.abs(px(x) - pointer) < Math.abs(px(best) - pointer) ? x : best));
      const index = xs.indexOf(nearest);
      const grid = yTicks.map((tick) => `<path d="M${pad.left} ${py(tick)}H${width - pad.right}" class="grid"/><text x="${pad.left - 9}" y="${py(tick) + 4}" text-anchor="end">${formatY(tick)}</text>`);
      const axis = xTicks.map(({ at, text }) => `<text x="${px(at)}" y="${HEIGHT - 11}" text-anchor="${at === high ? 'end' : at === low ? 'start' : 'middle'}">${text}</text>`);
      const lines = series.map(({ tone, values }) => `<path class="line ${tone}" d="${values.map((value, position) => `${position === 0 ? 'M' : 'L'}${px(xs[position]).toFixed(1)} ${py(value).toFixed(1)}`).join('')}"/>`);
      const dots = series.map(({ tone, values }) => (index === -1 ? '' : `<circle class="dot ${tone}" cx="${px(nearest)}" cy="${py(values[index])}" r="5"/>`));
      const cross = index === -1 ? '' : `<path d="M${px(nearest)} ${pad.top}V${HEIGHT - pad.bottom}" class="cross"/>`;
      const tip = index === -1 ? '' : `<div class="tip${px(nearest) > width / 2 ? ' left' : ''}" style="left:${px(nearest)}px"><span>${formatX(nearest)}</span>${series.map(({ name, tone, values }) => `<span><i class="${tone}"></i><b>${formatY(values[index])}</b> ${name}</span>`).join('')}</div>`;
      box.innerHTML = `<svg width="${width}" height="${HEIGHT}" role="img" aria-label="${label}">${grid.join('')}${axis.join('')}${cross}${lines.join('')}${dots.join('')}</svg>${tip}<p class="axis-title">${xTitle}</p>`;
    }
    box.addEventListener('pointermove', (event) => {
      pointer = event.clientX - box.getBoundingClientRect().left;
      draw();
    });
    box.addEventListener('pointerleave', () => {
      pointer = null;
      draw();
    });
    onResize(box, draw);
    return draw;
  }
  const lineKey = (items) => `<p class="legend">${items.map(([tone, name]) => `<span><i class="key-line ${tone}"></i>${name}</span>`).join('')}</p>`;

  function mountPartitions(host) {
    const cores = Array.from({ length: 16 }, (_, index) => index + 1);
    const speed = (crossShare) => cores.map((count) => Model.partitionedThroughput({ cores: count, crossShare, singleMs: 0.5, crossMs: 2 }));
    host.innerHTML = `<div class="dials">${dial({ id: 'share', label: 'Межсекционных транзакций:', min: 0, max: 50, step: 1, value: 10 })}</div>${lineKey([['main', 'ваша доля межсекционных'], ['ref', 'все транзакции внутри своей секции']])}`;
    const draw = chart(host, () => ({
      xs: cores,
      series: [{ name: 'все внутри секций', tone: 'ref', values: speed(0) }, { name: 'при вашей доле', tone: 'main', values: speed(dialValue(host, 'share') / 100) }],
      xTicks: [1, 4, 8, 12, 16].map((at) => ({ at, text: at })),
      yTicks: [0, 8000, 16000, 24000, 32000],
      xTitle: 'Ядра, по одной секции на каждое. По вертикали транзакции в секунду.',
      formatX: (count) => `Ядер: ${count}`,
      formatY: (value) => decimal(value),
      label: 'Транзакций в секунду в зависимости от числа ядер',
    }));
    host.insertAdjacentHTML('beforeend', '<p class="say"></p>');
    function render() {
      const share = dialValue(host, 'share');
      const values = speed(share / 100);
      show(host, 'share', percent(share / 100));
      one('.say', host).textContent = `16 ядер вместо одного ускоряют запись в ${decimal(values.at(-1) / values[0], 1)} раза. Расчёт условный: своя секция 0,5 мс, межсекционная транзакция останавливает все ядра на 2 мс.`;
      draw();
    }
    host.addEventListener('input', render);
    render();
  }

  function mountConflicts(host) {
    const ROWS_READ = 10;
    const durations = Array.from({ length: 61 }, (_, index) => index / 20);
    const chance = (exponent) => Model.conflictChance({ rowsRead: ROWS_READ, rows: 10 ** dialValue(host, 'rows'), rivals: (dialValue(host, 'rate') * 10 ** exponent) / 1000 });
    const share = (value) => percent(value, value > 0 && value < 0.1 ? 1 : 0);
    const lasting = (exponent) => (exponent === 3 ? '1 с' : `${decimal(10 ** exponent)} мс`);
    host.innerHTML = `<div class="dials">${dial({ id: 'rows', label: 'Строк, за которые борются:', min: 2, max: 5, step: 0.1, value: 3 })}${dial({ id: 'rate', label: 'Чужих записей в секунду:', min: 10, max: 1000, step: 10, value: 200 })}</div>`;
    const draw = chart(host, () => ({
      xs: durations,
      series: [{ name: 'шанс повтора', tone: 'main', values: durations.map(chance) }],
      xTicks: [0, 1, 2, 3].map((at) => ({ at, text: lasting(at) })),
      yTicks: [0, 0.25, 0.5, 0.75, 1],
      xTitle: 'Длительность транзакции. По вертикали шанс, что её придётся повторить.',
      formatX: lasting,
      formatY: share,
      label: 'Шанс повтора в зависимости от длительности транзакции',
    }));
    host.insertAdjacentHTML('beforeend', '<p class="say"></p>');
    function render() {
      show(host, 'rows', decimal(Math.round(10 ** dialValue(host, 'rows'))));
      show(host, 'rate', decimal(dialValue(host, 'rate')));
      one('.say', host).textContent = `Транзакцию на 10 мс придётся повторять в ${share(chance(1))} случаев, на 100 мс в ${share(chance(2))}, на секунду в ${share(chance(3))}. Оценка грубая: транзакция читает ${ROWS_READ} случайных строк, каждый соперник меняет одну.`;
      draw();
    }
    host.addEventListener('input', render);
    render();
  }

  /* ---------- Очередь за долгим отчётом ---------- */

  function mountQueue(host) {
    const END = 9;
    const arrivals = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5];
    host.innerHTML = `<div class="dials">${dial({ id: 'lasts', label: 'Отчёт идёт:', min: 0, max: 6, step: 0.5, value: 3 })}</div><div class="pair queue"></div><p class="legend"><span><i class="swatch report"></i>отчёт читает всю таблицу</span><span><i class="swatch line two"></i>покупка пишет свою строку</span><span><i class="swatch idle"></i>покупка ждёт замок</span></p>`;
    const at = (seconds) => `${(seconds / END) * 100}%`;
    function render() {
      const lasts = dialValue(host, 'lasts');
      show(host, 'lasts', `${decimal(lasts, 1)} с`);
      const panel = (title, readsLock) => {
        const purchases = Model.waitBehindReport({ report: { start: 1, lasts }, arrivals, lasts: 0.4, readsLock });
        const longest = Math.max(...purchases.map(({ waited }) => waited));
        const bars = purchases.map(({ arrives, starts, ends }) => `<div class="lane-bar">${starts > arrives ? `<i class="idle" style="left:${at(arrives)};width:${at(starts - arrives)}"></i>` : ''}<i class="work" style="left:${at(starts)};width:${at(ends - starts)}"></i></div>`).join('');
        return `<div><h3>${title}</h3><div class="lanes"><div class="lane-bar"><i class="report" style="left:${at(1)};width:${at(lasts)}"></i></div>${bars}</div><p class="axis"><span>0 с</span><span>${END} с</span></p><p>${longest === 0 ? 'Никто не ждал.' : `Самая невезучая покупка ждала <strong>${decimal(longest, 1)} с</strong>.`}</p></div>`;
      };
      one('.queue', host).innerHTML = panel('Изоляция снимков', false) + panel('2PL', true);
    }
    host.addEventListener('input', render);
    render();
  }

  /* ---------- Итоговая таблица ---------- */

  function mountSummary(host) {
    const troubles = [
      ['posters', 'Грязная запись', 'read-committed'],
      ['price', 'Грязное чтение', 'read-committed'],
      ['cash', 'Асимметрия чтения', 'snapshot'],
      ['stock', 'Потерянное обновление', 'lost-update'],
      ['exits', 'Асимметрия записи', 'write-skew'],
      ['hall', 'Фантом', 'phantom'],
    ];
    const levels = { none: 'Без изоляции', readUncommitted: 'Read uncom&shy;mitted', readCommitted: 'Read com&shy;mitted', snapshot: 'Изоляция снимков', ssi: 'Сериали&shy;зуемость' };
    const cell = (storyId, level) => {
      const { seed, variants, isRight } = Stories[storyId];
      const mixes = Model.explore({ seed, programs: variants.naive.programs }, level, isRight);
      const broken = mixes.filter(({ outcome }) => outcome === 'broken').length;
      const dots = [...mixes].sort((a, b) => Number(b.outcome === 'broken') - Number(a.outcome === 'broken')).map(({ outcome }) => `<i class="${outcome === 'broken' ? 'bad' : ''}"></i>`).join('');
      return `<td class="${broken > 0 ? 'bad' : ''}"><div class="dots" aria-hidden="true">${dots}</div><span>${broken > 0 ? `${broken} из ${mixes.length}` : `${icon('ok')}<span class="sr">защищает</span>`}</span></td>`;
    };
    host.innerHTML = `<div class="scroll" tabindex="0"><table class="summary"><thead><tr><td></td>${Object.values(levels).map((name) => `<th scope="col">${name}</th>`).join('')}</tr></thead><tbody>${troubles.map(([storyId, name, anchor]) => `<tr><th scope="row"><a href="#${anchor}">${name}</a></th>${Object.keys(levels).map((level) => cell(storyId, level)).join('')}</tr>`).join('')}</tbody></table></div><p class="small">Потерянное обновление на снимке закрывают PostgreSQL, Oracle и SQL Server. MySQL его пропускает.</p>`;
  }

  /* ---------- Выбор защиты ---------- */

  function mountChoice(host) {
    const TREE = {
      start: { ask: 'Транзакция записывает данные?', answers: [['Нет, только читает', 'readOnly'], ['Да', 'depends']] },
      depends: { ask: 'То, что она записывает, зависит от прочитанного?', answers: [['Нет', 'plain'], ['Да', 'sameRow']] },
      sameRow: { ask: 'Она меняет ту же строку, которую прочитала?', answers: [['Да, ту же самую', 'countable'], ['Нет, решает по одним, а меняет другие', 'exists']] },
      countable: { ask: 'Новое значение может посчитать сама база?', answers: [['Да, например «минус два»', 'atomic'], ['Нет, нужен мой код', 'lock']] },
      exists: { ask: 'Строки, по которым она решает, уже есть в базе?', answers: [['Да', 'lockRead'], ['Нет, она проверяет, что их нет', 'describable']] },
      describable: { ask: 'Правило можно описать ограничением базы?', answers: [['Да, например «логин уникален»', 'constraint'], ['Нет', 'serializable']] },
      readOnly: { title: 'Изоляция снимков', text: 'Отчёт или копия увидят один момент и никому не помешают.', code: 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' },
      plain: { title: 'Read committed', text: 'Хватит обычной транзакции: никто не увидит половину её записей.', code: 'BEGIN; … COMMIT;' },
      atomic: { title: 'Один UPDATE', text: 'База посчитает новое значение под замком, терять нечего.', code: 'UPDATE stock SET qty = qty - 2 WHERE id = 7;' },
      lock: { title: 'Замок при чтении или сравнение перед записью', text: 'Конфликты часты — берите замок. Редки — сравнивайте номер версии: ждать никто не будет, но проигравший начнёт заново.', code: 'SELECT … WHERE id = 7 FOR UPDATE;\n-- или\nUPDATE … WHERE id = 7 AND version = 3;' },
      lockRead: { title: 'Замок на всё прочитанное или сериализуемость', text: 'Заприте все строки, по которым принимаете решение, а не только ту, что меняете.', code: 'SELECT * FROM exits WHERE is_open FOR UPDATE;' },
      constraint: { title: 'Ограничение в базе', text: 'База не пропустит вторую строку, даже если про проверку в коде забудут.', code: 'UNIQUE (login)\n-- пересечение времени в PostgreSQL\nEXCLUDE USING gist (hall WITH =, during WITH &&)' },
      serializable: { title: 'Сериализуемость', text: 'И обязательно повтор при ошибке сериализации. Если такого уровня нет, создайте строки, которые можно запереть.', code: 'BEGIN ISOLATION LEVEL SERIALIZABLE;' },
    };
    let path = ['start'];
    function render() {
      const trail = path.slice(0, -1).map((id, index) => `<li><span>${TREE[id].ask}</span><button type="button" data-back="${index}">${TREE[id].answers.find(([, next]) => next === path[index + 1])[0]}</button></li>`);
      const node = TREE[path.at(-1)];
      const step = node.ask === undefined ? `<div class="answer" tabindex="-1"><h3>${node.title}</h3><p>${node.text}</p><pre tabindex="0"><code>${node.code}</code></pre><button type="button" class="btn" data-back="0">Начать сначала</button></div>` : `<div class="ask"><h3>${node.ask}</h3><div class="pick">${node.answers.map(([label, next]) => `<button type="button" data-next="${next}">${label}</button>`).join('')}</div></div>`;
      host.innerHTML = `${trail.length === 0 ? '' : `<ol class="trail">${trail.join('')}</ol>`}${step}`;
    }
    host.addEventListener('click', ({ target }) => {
      const { next, back } = target.closest('button')?.dataset ?? {};
      if (next === undefined && back === undefined) return;
      path = next === undefined ? path.slice(0, Number(back) + 1) : [...path, next];
      render();
      one('.answer, .ask button', host)?.focus({ preventScroll: true });
    });
    render();
  }

  /* ---------- Оглавление и тема ---------- */

  function mountRail() {
    const links = all('.rail a');
    const sections = links.map((link) => one(link.getAttribute('href')));
    function mark() {
      /** Язык сменили, и у страницы уже другое оглавление. */
      if (!links[0].isConnected) {
        removeEventListener('scroll', mark);
        return;
      }
      const passed = sections.filter((section) => section.getBoundingClientRect().top < innerHeight * 0.35);
      const active = Math.max(0, passed.length - 1);
      links.forEach((link, index) => (index === active ? link.setAttribute('aria-current', 'true') : link.removeAttribute('aria-current')));
    }
    addEventListener('scroll', mark, { passive: true });
    mark();
  }

  /** Кадры в заставке части меняются местами один раз, когда она появляется на экране. */
  function mountBands() {
    const watcher = new IntersectionObserver((entries) => entries.filter(({ isIntersecting }) => isIntersecting).forEach(({ target }) => target.classList.add('moved')), { threshold: 0.9 });
    for (const band of all('.band')) watcher.observe(band);
  }

  function mountTheme() {
    const button = one('#theme');
    const label = () => { button.textContent = root.dataset.theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'; };
    /** Кнопка стоит вне страницы и смену языка переживает, поэтому обработчик у неё один. */
    button.onclick = () => {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      label();
    };
    button.hidden = false;
    label();
  }

  const WIDGETS = {
    crash: mountCrash,
    durability: mountDurability,
    objects: mountObjects,
    retry: (host) => mountQuestions(host, { questions: RETRY, sum: (score, total) => `С первого раза верно ${score} из ${total}.` }),
    versions: mountVersions,
    booth: mountBooth,
    rounds: mountRounds,
    locks: mountLocks,
    ranges: mountRanges,
    serial: mountSerial,
    partitions: mountPartitions,
    queue: mountQueue,
    conflicts: mountConflicts,
    summary: mountSummary,
    choice: mountChoice,
    quiz: (host) => mountQuestions(host, { questions: QUIZ, sum: (score, total) => `С первого раза верно ${score} из ${total}.${score === total ? ' Глава усвоена.' : ' Вернитесь к разделам, где ошиблись.'}` }),
  };
  for (const host of all('[data-lab]')) mountLab(host);
  for (const host of all('[data-widget]')) WIDGETS[host.dataset.widget](host);
  mountHoods();
  mountRail();
  mountBands();
  mountTheme();
})();
