const Model = (() => {
  /**
   * Правила уровней изоляции: отличия от Read committed. Движок читает только эти поля и не знает имён уровней.
   * reads: что видит чтение — 'latest' последнюю запись, даже незафиксированную, 'committed' последнюю зафиксированную,
   *   'snapshot' то, что было зафиксировано к началу транзакции.
   * writeLocks, readLocks: держат ли запись и чтение замок до конца транзакции.
   * onNewerVersion: что делать, если строку после снимка уже изменил и зафиксировал кто-то другой.
   * checkPremise: проверять ли при фиксации, что прочитанное не устарело.
   * oneAtATime: ждать ли, пока закончится уже начатая транзакция.
   */
  const READ_COMMITTED = { reads: 'committed', writeLocks: true, readLocks: false, onNewerVersion: 'overwrite', checkPremise: false, oneAtATime: false };
  const LEVELS = {
    none: { ...READ_COMMITTED, reads: 'latest', writeLocks: false },
    readUncommitted: { ...READ_COMMITTED, reads: 'latest' },
    readCommitted: READ_COMMITTED,
    snapshot: { ...READ_COMMITTED, reads: 'snapshot', onNewerVersion: 'abort' },
    snapshotMysql: { ...READ_COMMITTED, reads: 'snapshot' },
    serial: { ...READ_COMMITTED, oneAtATime: true },
    twoPhase: { ...READ_COMMITTED, readLocks: true },
    ssi: { ...READ_COMMITTED, reads: 'snapshot', onNewerVersion: 'abort', checkPremise: true },
  };

  /** Исходные строки создала давно закончившаяся транзакция с этим номером. */
  const SEED_XID = 100;

  /**
   * Номера транзакций и их судьба, как в PostgreSQL: номер выдаётся при первой записи, а не в начале транзакции.
   * Снимок — три числа: с какого номера есть незаконченные, с какого номера не видно никого и кто работал в этот момент.
   */
  function createLedger() {
    const fates = new Map([[SEED_XID, 'committed']]);
    const owners = new Map([[SEED_XID, null]]);
    return {
      open(owner) {
        const xid = Math.max(...fates.keys()) + 1;
        fates.set(xid, 'running');
        owners.set(xid, owner);
        return xid;
      },
      ownerOf: (xid) => owners.get(xid) ?? null,
      close: (xid, fate) => fates.set(xid, fate),
      fateOf: (xid) => fates.get(xid),
      /** Свой номер нижнюю границу двигает, но в список работающих не попадает. */
      snapshot(own) {
        const xids = [...fates.keys()];
        const xmax = Math.max(...xids.filter((xid) => fates.get(xid) !== 'running')) + 1;
        const running = xids.filter((xid) => xid < xmax && fates.get(xid) === 'running');
        return `${running[0] ?? xmax}:${xmax}:${running.filter((xid) => xid !== own).join(',')}`;
      },
    };
  }

  /**
   * Хранилище версий: запись добавляет версию, фиксация ставит на неё момент по часам базы.
   * Прерванные версии остаются лежать, но ни одно чтение их не находит. xmax — кто заменил или запер версию.
   */
  function createStore(seed) {
    const versions = Object.entries(seed).map(([key, value]) => ({ key, value, previous: undefined, writer: null, xmin: SEED_XID, xmax: null, commit: 0, isAborted: false }));
    let clock = 0;
    const lastWhere = (key, fits) => versions.findLast((version) => version.key === key && !version.isAborted && fits(version));
    return {
      now: () => clock,
      keys: () => [...new Set(versions.map(({ key }) => key))],
      latest: (key) => lastWhere(key, () => true),
      committed: (key) => lastWhere(key, ({ commit }) => commit !== null),
      asOf: (key, moment) => lastWhere(key, ({ commit }) => commit !== null && commit <= moment),
      own: (key, session) => lastWhere(key, ({ writer, commit }) => writer === session && commit === null),
      pending: (key) => versions.filter((version) => version.key === key && version.commit === null && !version.isAborted).map(({ writer, value }) => ({ tx: writer.tx, value })),
      heap: () => versions,
      committedAfter: (moment) => versions.filter(({ commit }) => commit !== null && commit > moment),
      put({ replaces, ...version }) {
        if (replaces !== undefined) replaces.xmax = { xid: version.xmin, kind: 'replaced' };
        versions.push({ ...version, xmax: null, commit: null, isAborted: false });
      },
      commit(session) {
        clock += 1;
        for (const version of versions) if (version.writer === session && version.commit === null && !version.isAborted) version.commit = clock;
      },
      discard(session) {
        for (const version of versions) if (version.writer === session && version.commit === null) version.isAborted = true;
      },
      rows: () => Object.fromEntries(versions.filter(({ commit }) => commit !== null).map(({ key, value }) => [key, value])),
    };
  }

  /** Задевает ли запись то, что нашло чтение: условие поиска проверяется и для старого, и для нового значения строки. */
  const affects = (write, read) => write.values.some((value) => value !== undefined && read.covers(value, write.key));

  /**
   * Выполняет программы транзакций в заданном порядке шагов.
   * Возвращает картину базы до первого шага, журнал событий, итоговые строки и то, что каждая транзакция прочитала.
   * Прерванная базой транзакция повторяется целиком, когда остальные шаги закончились: так поступает приложение.
   */
  function run(story, level, order) {
    const rules = LEVELS[level];
    const store = createStore(story.seed);
    const ledger = createLedger();
    const events = [];
    const fresh = () => ({ next: 0, seen: {}, xid: null, snapshot: null, snapshotText: null, targets: null, pendingCheck: null, reads: [], writes: [], changed: false, waitsFor: null, state: 'active' });
    const sessions = story.programs.map((program, tx) => ({ tx, program, attempt: 1, queued: 0, ...fresh() }));
    const rivals = (session) => sessions.filter((other) => other !== session);

    const visible = {
      latest: (key) => store.latest(key),
      committed: (key) => store.committed(key),
      snapshot: (key, session) => store.asOf(key, session.snapshot),
    }[rules.reads];
    const newest = rules.reads === 'latest' ? store.latest : store.committed;

    const holdsWriteLock = (key) => (other) => rules.writeLocks && other.writes.some((write) => write.key === key);
    const holdsReadLock = (write) => (other) => rules.readLocks && other.reads.some((read) => affects(write, read));
    const wroteInto = (read) => (other) => rules.readLocks && other.writes.some((write) => affects(write, read));
    const isRunning = (other) => rules.oneAtATime && other.next > 0 && (other.state === 'active' || other.state === 'waiting');

    /** Ждать имеет смысл, только если тот, кого ждём, сам не ждёт нас. */
    const waitFor = (session, holder) =>
      holder.waitsFor === session ? { type: 'abort', reason: 'deadlock', by: holder.tx } : { type: 'wait', by: holder.tx };

    const changedSinceSnapshot = (session, key) => rules.onNewerVersion === 'abort' && store.committed(key)?.commit > session.snapshot;

    /**
     * Находит строки, которые видит транзакция. С lock: 'forUpdate' ещё и запирает их, как SELECT … FOR UPDATE.
     * Запирающее чтение берёт свежие строки, а не снимок, если уровень не прерывает опоздавших: так делает InnoDB.
     */
    function find(session, read, lock) {
      const holder = rivals(session).find(wroteInto(read));
      if (holder !== undefined) return { stop: waitFor(session, holder) };
      const source = lock === 'forUpdate' && rules.onNewerVersion === 'overwrite' ? newest : visible;
      const rows = store
        .keys()
        .map((key) => ({ key, value: (store.own(key, session) ?? source(key, session))?.value }))
        .filter(({ key, value }) => value !== undefined && read.covers(value, key));
      const { stop, locked } = lock === 'forUpdate' ? lockRows(session, rows, read) : { locked: rows };
      if (stop !== undefined) return { stop };
      session.reads.push(read);
      return { rows: locked };
    }

    /**
     * Запирает найденные строки по одной и останавливается на первой занятой: уже взятые замки остаются.
     * После ожидания строку проверяет заново, по свежей версии. Не подошла — в ответ не попадёт, но замок на ней останется.
     */
    function lockRows(session, rows, read) {
      session.targets ??= rows.map(({ key }) => key);
      for (const key of session.targets.filter((each) => !session.writes.some((write) => write.key === each))) {
        const holder = rivals(session).find(holdsWriteLock(key));
        if (holder !== undefined) return { stop: waitFor(session, holder) };
        if (changedSinceSnapshot(session, key)) return { stop: { type: 'abort', reason: 'newerVersion' } };
        session.xid ??= ledger.open(session.tx);
        const version = store.own(key, session) ?? newest(key);
        version.xmax = { xid: session.xid, kind: 'locked' };
        session.writes.push({ key, values: [version.value] });
      }
      const locked = session.targets.map((key) => ({ key, value: (store.own(key, session) ?? newest(key)).value }));
      session.targets = null;
      return { locked: locked.filter(({ key, value }) => read.covers(value, key)) };
    }

    /** Ограничение проверяет сама база, когда строка уже вставлена. Ей видно всё: и чужое незафиксированное, и появившееся после снимка. */
    function violation(session, write, conflicts) {
      const [, mine] = write.values;
      const clash = store.keys().map((key) => store.latest(key)).find((version) => version !== undefined && version.key !== write.key && conflicts(mine, version.value));
      if (clash === undefined) return undefined;
      return clash.commit === null ? waitFor(session, clash.writer) : { type: 'reject', reason: 'constraint' };
    }

    const operations = {
      read(session, step) {
        const { stop, rows } = find(session, { covers: (value, key) => key === step.key }, step.lock);
        if (stop !== undefined) return stop;
        session.seen[step.as] = rows[0].value;
        return { type: 'read', value: rows[0].value };
      },
      scan(session, step) {
        const { stop, rows } = find(session, { covers: step.where }, step.lock);
        if (stop !== undefined) return stop;
        session.seen[step.as] = rows;
        return { type: 'scan', value: rows };
      },
      /** Несколько команд одним шагом: останавливается на первой, которая не смогла выполниться. */
      batch(session, { steps }) {
        const [step, ...rest] = steps;
        const outcome = operations[step.op](session, step);
        const isStopped = outcome.type === 'wait' || outcome.type === 'abort';
        return isStopped || rest.length === 0 ? outcome : operations.batch(session, { steps: rest });
      },
      write(session, step) {
        if (step.when !== undefined && !step.when(session.seen)) return { type: 'refuse' };
        session.xid ??= ledger.open(session.tx);
        const writer = rivals(session).find(holdsWriteLock(step.key));
        if (writer !== undefined) return waitFor(session, writer);
        if (changedSinceSnapshot(session, step.key)) return { type: 'abort', reason: 'newerVersion' };
        const existing = store.own(step.key, session) ?? newest(step.key);
        if (step.expect !== undefined && step.expect(session.seen) !== existing.value) return { type: 'abort', reason: 'valueChanged' };
        const value = step.value(session.seen, existing?.value);
        const write = { key: step.key, values: [existing?.value, value] };
        const reader = rivals(session).find(holdsReadLock(write));
        if (reader !== undefined) return waitFor(session, reader);
        const isAlreadyInserted = session.pendingCheck === step.key;
        if (!isAlreadyInserted) {
          session.writes.push(write);
          session.changed = true;
          store.put({ key: step.key, value, previous: existing?.value, writer: session, xmin: session.xid, replaces: existing });
        }
        const refusal = step.unique === undefined ? undefined : violation(session, write, step.unique);
        session.pendingCheck = refusal?.type === 'wait' ? step.key : null;
        return refusal ?? { type: 'write', value };
      },
      commit(session) {
        if (rules.checkPremise && isPremiseStale(session)) return { type: 'abort', reason: 'staleRead' };
        store.commit(session);
        return { type: 'commit' };
      },
      rollback(session) {
        store.discard(session);
        return { type: 'rollback' };
      },
    };
    /** 'reject' — ошибка, которую повтор не исправит, поэтому такую транзакцию приложение не повторяет. */
    const stateAfter = { wait: 'waiting', abort: 'aborted', reject: 'finished', commit: 'finished', rollback: 'finished' };

    /** Читающую транзакцию прерывать незачем: она ничего не записала на основе устаревших данных. */
    const isPremiseStale = (session) =>
      session.changed &&
      store
        .committedAfter(session.snapshot)
        .some(({ key, value, previous }) => session.reads.some((read) => affects({ key, values: [previous, value] }, read)));

    function advance(session, { resumed }) {
      session.snapshot ??= store.now();
      session.snapshotText ??= ledger.snapshot(session.xid);
      const position = session.next;
      const step = session.program[position];
      const running = rivals(session).find(isRunning);
      const outcome = running === undefined ? operations[step.op](session, step) : waitFor(session, running);
      session.state = stateAfter[outcome.type] ?? 'active';
      session.waitsFor = session.state === 'waiting' ? sessions[outcome.by] : null;
      if (session.state !== 'waiting') session.next += 1;
      if (outcome.type === 'abort' || outcome.type === 'reject') store.discard(session);
      const isOver = session.state === 'aborted' || session.state === 'finished';
      if (isOver && session.xid !== null) ledger.close(session.xid, outcome.type === 'commit' ? 'committed' : 'aborted');
      if (isOver) Object.assign(session, { reads: [], writes: [] });
      events.push({ tx: session.tx, attempt: session.attempt, step: position, resumed, ...outcome, picture: picture() });
      if (isOver) for (const waiting of sessions.filter(({ state }) => state === 'waiting')) resume(waiting);
    }

    /** Состояние базы и транзакций сразу после шага: по нему страница рисует схему. */
    const picture = () => ({
      rows: Object.fromEntries(store.keys().map((key) => [key, { committed: store.committed(key)?.value, pending: store.pending(key) }])),
      seen: sessions.map(({ seen }) => ({ ...seen })),
      states: sessions.map(({ state }) => state),
      locked: sessions.map(({ writes }) => (rules.writeLocks ? [...new Set(writes.map(({ key }) => key))] : [])),
      marks: sessions.map((session) => (rules.readLocks || rules.checkPremise ? marksOf(session) : [])),
      heap: store.heap().map(heapRow),
      sessions: sessions.map((session) => ({ xid: session.xid, snapshot: snapshotOf(session), waitsFor: session.waitsFor?.tx ?? null, waitsForXid: session.waitsFor?.xid ?? null })),
    });

    /** Версия так, как она лежит в таблице. Снятый замок следа не оставляет, а номер прерванной транзакции остаётся в xmax. */
    const heapRow = ({ key, value, xmin, xmax }, index, versions) => {
      const isReleased = xmax?.kind === 'locked' && ledger.fateOf(xmax.xid) !== 'running';
      const onlookers = sessions.filter((session) => session.state === 'active' || session.state === 'waiting');
      return {
        key,
        value,
        xmin,
        state: ledger.fateOf(xmin),
        xminOwner: ledger.ownerOf(xmin),
        xmax: xmax === null || isReleased ? null : xmax.xid,
        xmaxKind: xmax === null || isReleased ? null : xmax.kind,
        xmaxState: xmax === null || isReleased ? null : ledger.fateOf(xmax.xid),
        xmaxOwner: xmax === null || isReleased ? null : ledger.ownerOf(xmax.xid),
        seenBy: onlookers.filter((session) => (store.own(key, session) ?? visible(key, { snapshot: session.snapshot ?? store.now() })) === versions[index]).map(({ tx }) => tx),
      };
    };
    /** Каким снимком воспользуется следующий SELECT: своим, если уровень держит его до конца, иначе новым. */
    const snapshotOf = (session) => (rules.reads === 'snapshot' ? (session.snapshotText ?? ledger.snapshot(session.xid)) : ledger.snapshot(session.xid));

    /** Какие строки своего снимка транзакция прочитала и не изменил ли их с тех пор кто-то другой. */
    const marksOf = ({ reads, snapshot }) =>
      store
        .keys()
        .map((key) => store.asOf(key, snapshot))
        .filter((version) => version !== undefined && reads.some((read) => read.covers(version.value, version.key)))
        .map(({ key }) => ({ key, isStale: store.committed(key).commit > snapshot }));

    /** Замок свободен: выполняется отложенный шаг, а за ним — те, что пришли за время ожидания. */
    function resume(session) {
      advance(session, { resumed: true });
      while (session.queued > 0 && session.state === 'active') {
        session.queued -= 1;
        advance(session, { resumed: false });
      }
    }

    function repeat(session) {
      Object.assign(session, fresh(), { attempt: session.attempt + 1 });
      while (session.state === 'active') advance(session, { resumed: false });
    }

    const start = picture();
    for (const index of order) {
      const session = sessions[index];
      if (session.state === 'waiting') session.queued += 1;
      if (session.state === 'active') advance(session, { resumed: false });
    }
    for (const session of sessions) if (session.state === 'aborted') repeat(session);
    return { start, events, rows: store.rows(), seen: sessions.map(({ seen }) => seen) };
  }

  /** Все способы перемешать шаги двух транзакций, не меняя порядок внутри каждой. Элемент порядка — номер транзакции. */
  function orders(first, second) {
    if (first === 0) return [Array(second).fill(1)];
    if (second === 0) return [Array(first).fill(0)];
    return [...orders(first - 1, second).map((rest) => [0, ...rest]), ...orders(first, second - 1).map((rest) => [1, ...rest])];
  }

  /** Чем кончился прогон: правило нарушено либо соблюдено — даром, ценой ожидания или ценой отката. */
  function outcomeOf(result, isRight) {
    const happened = (...types) => result.events.some(({ type }) => types.includes(type));
    if (!isRight(result)) return 'broken';
    if (happened('abort', 'reject')) return 'aborted';
    return happened('wait') ? 'waited' : 'clean';
  }

  /** Прогоняет все порядки шагов на одном уровне изоляции. */
  function explore(story, level, isRight) {
    const [first, second] = story.programs;
    return orders(first.length, second.length).map((order) => {
      const result = run(story, level, order);
      return { order, result, outcome: outcomeOf(result, isRight) };
    });
  }

  /**
   * Какие версии строки видит транзакция, начавшаяся в заданный момент, и почему остальные скрыты.
   * Это правила видимости снимка: чужое видно, только если зафиксировано до начала вашей транзакции.
   */
  function versionsAt({ transactions, versions }, moment) {
    const byId = new Map(transactions.map((transaction) => [transaction.id, transaction]));
    const isCommittedBy = (id) => byId.get(id).state === 'committed' && byId.get(id).end <= moment;
    const why = ({ createdBy, deletedBy }) => {
      const creator = byId.get(createdBy);
      if (creator.start > moment) return 'notStarted';
      if (creator.end > moment) return 'notCommitted';
      if (creator.state === 'aborted') return 'aborted';
      return deletedBy !== null && isCommittedBy(deletedBy) ? 'replaced' : 'visible';
    };
    return versions.map((version) => ({ ...version, why: why(version) }));
  }

  /** Сколько ждёт каждая покупка, если посреди потока идёт долгий отчёт. Если чтение берёт замки, покупки ждут его конца. */
  function waitBehindReport({ report, arrivals, lasts, readsLock }) {
    const reportEnds = report.start + report.lasts;
    return arrivals.map((arrives) => {
      const isBlocked = readsLock && arrives >= report.start && arrives < reportEnds;
      const starts = isBlocked ? reportEnds : arrives;
      return { arrives, starts, ends: starts + lasts, waited: starts - arrives };
    });
  }

  /** Транзакций в секунду в одном потоке: приложение шлёт команды по одной или отдаёт всю процедуру сразу. */
  function serialThroughput({ queries, roundTripMs, workMs }) {
    const perSecond = (milliseconds) => Math.round(1000 / milliseconds);
    return { interactive: perSecond(queries * (roundTripMs + workMs)), procedure: perSecond(queries * workMs) };
  }

  /** Транзакций в секунду на всех ядрах: односекционная занимает одно ядро, межсекционная останавливает все. */
  function partitionedThroughput({ cores, crossShare, singleMs, crossMs }) {
    const coreMsPerTransaction = (1 - crossShare) * singleMs + crossShare * cores * crossMs;
    return Math.round((cores * 1000) / coreMsPerTransaction);
  }

  /** Шанс, что хотя бы один соперник изменит хотя бы одну прочитанную строку. Каждый меняет одну случайную строку. */
  const conflictChance = ({ rowsRead, rivals, rows }) => 1 - (1 - rowsRead / rows) ** rivals;

  return { LEVELS, run, orders, explore, versionsAt, waitBehindReport, serialThroughput, partitionedThroughput, conflictChance };
})();
