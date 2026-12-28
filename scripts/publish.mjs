// Делает из рабочей версии страницы публичную: меняет то, что имеет смысл только на компьютере автора,
// добавляет превью для ссылок и переносит тесты. Находит не то, что ждал, — останавливается и ничего не пишет.
// Запуск из корня репозитория: node scripts/publish.mjs "<папка с рабочей страницей>"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SITE = 'https://pub.martyshchen.com';
const REPOSITORY = 'https://github.com/andrew-mart/pub';
const CHAPTER = {
  file: 'Глава 7 — Транзакции.html',
  path: 'ddia/transactions',
  tests: 'tests/ddia-transactions',
  title: 'Транзакции — интерактивный разбор главы 7 книги Клеппмана',
};

const preview = ({ title, description, path }) => `<link rel="canonical" href="${SITE}/${path}/">
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<meta name="author" content="Andrei Martyshchenko">
<meta property="og:type" content="article">
<meta property="og:locale" content="ru_RU">
<meta property="og:site_name" content="pub.martyshchen.com">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${SITE}/${path}/">
<meta property="og:image" content="${SITE}/${path}/cover.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">`;

/** Каждая замена должна найти своё место ровно один раз: иначе рабочая страница изменилась, и правило пора проверить. */
function replaceOnce(text, [from, to]) {
  const found = text.split(from).length - 1;
  if (found !== 1) throw new Error(`Ждал одно место, нашёл ${found}: ${from.slice(0, 90)}`);
  return text.replace(from, () => to);
}

function descriptionOf(html) {
  const description = /<meta name="description" content="([^"]+)">/.exec(html)?.[1];
  if (description === undefined) throw new Error('На странице нет описания');
  return description;
}

const pageRules = ({ title, path, description }) => [
  ['<title>Глава 7 — Транзакции</title>', `<title>${title}</title>`],
  ['<meta name="tags" content="', '<meta name="keywords" content="'],
  ['<meta name="date" content="', `${preview({ title, description, path })}\n<meta name="date" content="`],
  ['Тему в Docs задаёт само приложение, поэтому своя кнопка нужна только странице, открытой напрямую.', 'Во фрейме тему задаёт тот, кто встроил страницу, поэтому своя кнопка нужна только странице, открытой напрямую.'],
  ['<h2>О странице</h2>\n', `<h2>О странице</h2>
  <p>Это самостоятельный разбор. Идеи и порядок тем взяты из седьмой главы, а текст, примеры, рисунки и модель базы свои. С автором книги и издательством страница не связана.</p>
  <p>Автор — <a href="https://martyshchen.com">Andrei Martyshchenko</a>. Исходники и тесты лежат <a href="${REPOSITORY}">на GitHub</a>, все публикации — <a href="/">на главной</a>.</p>
`],
  [', оно лежит в той же папке.', '.'],
  ['<li>Глава 7, стр. 265–316: <a href="../kleppman_m_vysokonagruzhennye_prilozheniya_programmirovanie.pdf">русское издание, PDF</a>.</li>', '<li>Мартин Клеппман, «Высоконагруженные приложения», глава 7, стр. 265–316. «Питер», 2018, ISBN 978-5-4461-0512-0. <a href="https://dataintensive.net/">Сайт книги</a>.</li>'],
  ['<a href="../../Егор%20Рогов%20-%20PostgreSQL%2016%20изнутри/PostgreSQL%2016%20изнутри%20(2024).pdf">«PostgreSQL 16 изнутри», PDF</a>', '<a href="https://edu.postgrespro.ru/postgresql_internals-16.pdf">«PostgreSQL 16 изнутри», PDF от издателя</a>'],
];

const testRules = (name) => [
  [`new URL('../${CHAPTER.file}', import.meta.url)`, `new URL('../../docs/${CHAPTER.path}/index.html', import.meta.url)`],
  [`// Запуск из папки страницы: node --test tests/${name}`, `// Запуск из корня репозитория: node --test ${CHAPTER.tests}/${name}`],
];

/** Следы рабочей версии: ссылки на соседние папки, пути диска, упоминания личного приложения. */
const LEFTOVERS = [/(href|src)="\.\.?\//, /\b[A-Z]:[\\/]/, /в той же папке/, /\bDocs\b/];

function assertPublic(name, text) {
  for (const trace of LEFTOVERS) {
    const found = trace.exec(text);
    if (found !== null) throw new Error(`${name}: остался след рабочей версии «${text.slice(found.index - 30, found.index + 50)}»`);
  }
}

const [, , folder] = process.argv;
if (folder === undefined || !existsSync(join(folder, CHAPTER.file))) throw new Error(`Укажите папку, где лежит «${CHAPTER.file}»`);

const draft = readFileSync(join(folder, CHAPTER.file), 'utf8').replace(/\r\n/g, '\n');
const page = pageRules({ ...CHAPTER, description: descriptionOf(draft) }).reduce(replaceOnce, draft);
const tests = readdirSync(join(folder, 'tests')).filter((name) => name.endsWith('.test.mjs')).map((name) => ({ name, text: testRules(name).reduce(replaceOnce, readFileSync(join(folder, 'tests', name), 'utf8').replace(/\r\n/g, '\n')) }));
assertPublic('страница', page);
for (const { name, text } of tests) assertPublic(name, text);

mkdirSync(join('docs', CHAPTER.path), { recursive: true });
mkdirSync(CHAPTER.tests, { recursive: true });
writeFileSync(join('docs', CHAPTER.path, 'index.html'), page);
for (const { name, text } of tests) writeFileSync(join(CHAPTER.tests, name), text);
console.log(`Готово: docs/${CHAPTER.path}/index.html, ${Math.round(page.length / 1024)} тыс. знаков, тестов ${tests.length} файлов`);
