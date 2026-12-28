// Проверка собранных страниц: на сайте лежит то, что сейчас в исходниках, и ссылки в них рабочие.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { buildPages } from '../scripts/pages.mjs';

const published = (path) => readFileSync(new URL(`../docs/${path}`, import.meta.url), 'utf8');
const pages = Object.entries(buildPages());
/** Страница в том виде, в каком её получает читатель каждого языка: английская разметка лежит в <template>. */
const markupOf = (html) => {
  const [russian, english = ''] = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').split('<template id="english"');
  return { russian, english };
};
const all = (pattern, text) => [...text.matchAll(pattern)].map(([, found]) => found);

test('docs_Should_HoldWhatTheSourcesBuildNow', () => {
  for (const [path, html] of pages) assert.ok(published(path).replace(/\r\n/g, '\n') === html, `docs/${path} отстаёт от исходников: запустите npm run build`);
});

test('chapter_Should_HaveTheSameSectionsAndDiagrams_InBothLanguages', () => {
  /** Порядок разделов, схем и ссылок без самих слов. Кнопки языка и темы и набор значков общие, они стоят до страницы. */
  const plan = (html) => {
    const page = html.slice(html.indexOf('<div class="page"')).replace(/<details data-only="ru">[\s\S]*?<\/details>/, '');
    return all(/ ((?:id|href|class|data-(?!presets|yes|if-yes)[\w-]+)="[^"]*")/g, page).filter((attribute) => !/^href="(http|\/)/.test(attribute));
  };
  const { russian, english } = markupOf(Object.fromEntries(pages)['ddia/transactions/index.html']);

  assert.ok(plan(russian).length > 300);
  assert.deepEqual(plan(english), plan(russian));
});

test('chapter_Should_SpeakOnlyEnglish_InItsEnglishMarkup', () => {
  const { english } = markupOf(Object.fromEntries(pages)['ddia/transactions/index.html']);

  assert.deepEqual(english.match(/[^<>]*(?:[а-яё]|\d\s?₽|>\d+[ \u00a0]\d{3}<)[^<>]*/gi), null);
});

test('links_Should_LeadToExistingSectionsAndPages', () => {
  const isPublished = (address) => existsSync(new URL(`../docs${address.replace(/[?#].*/, '')}`, import.meta.url));
  for (const [path, html] of pages) {
    /** Значки у двух языков общие, а раздел должен найтись в разметке того же языка. */
    const icons = all(/<symbol id="([^"]+)"/g, html);
    for (const [language, markup] of Object.entries(markupOf(html))) {
      const targets = new Set([...icons, ...all(/ id="([^"]+)"/g, markup)]);
      const isBroken = (href) => (href.startsWith('#') ? !targets.has(href.slice(1)) : href.startsWith('/') && !isPublished(href));

      assert.deepEqual(all(/ href="([^"]+)"/g, markup).filter(isBroken), [], `${path}, ${language}`);
    }
  }
});

/** Ссылки на соседние папки, пути диска и упоминания личного приложения имеют смысл только на компьютере автора. */
const PRIVATE = [/(?:href|src)="\.\.?\//, /\b[A-Z]:[\\/]/, /в той же папке/, /\bDocs\b/];

test('pages_Should_CarryNoTracesOfTheAuthorsComputer', () => {
  for (const [path, html] of pages) for (const trace of PRIVATE) assert.doesNotMatch(html, trace, path);
});
