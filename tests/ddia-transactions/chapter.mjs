// Общее для тестов страницы: её скрипты, запущенные в node, и все шаги, до которых может дойти читатель.
import { readFileSync } from 'node:fs';
import { chapterScript } from '../../scripts/pages.mjs';

/** Модули страницы на русском или на английском: ровно тот код, который попадает в сборку. Порядок имён — порядок запуска. */
export function modules(names, { EN = false } = {}) {
  const code = names.map((name) => chapterScript(`${name.toLowerCase()}.js`)).join('\n');
  return new Function('EN', `${code}\nreturn { ${names.join(', ')} };`)(EN);
}

export const body = readFileSync(new URL('../../src/ddia/transactions/body.html', import.meta.url), 'utf8');

/** Каждая схема страницы: история и уровни, которые в ней можно выбрать. */
const LABS = [...body.matchAll(/data-story="(\w+)" data-levels="([\w,]+)"/g)].map(([, story, levels]) => ({ story, levels: levels.split(',') }));

/** Все шаги всех порядков на всех схемах. */
export function* reachableSteps({ Model, Stories }) {
  for (const { story, levels } of LABS)
    for (const [variant, { programs }] of Object.entries(Stories[story].variants))
      for (const level of levels)
        for (const { order, result } of Model.explore({ seed: Stories[story].seed, programs }, level, () => true))
          for (const [index, event] of result.events.entries())
            yield { where: `${story}/${variant}/${level}/${order.join('')}/${index}`, story, programs, level, result, index, event };
}
