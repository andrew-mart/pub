// Собирает страницы сайта из src/ и возвращает их текстом. На диск их пишет build.mjs, а тест сверяет с тем, что лежит в docs/.
import { readFileSync } from 'node:fs';
import { translateHtml, translateScript } from './i18n.mjs';

const CHAPTER = 'ddia/transactions';
/** Скрипты, которые разговаривают с читателем. model.js считает только числа, переводить в нём нечего. */
const SPEAKING = ['stories.js', 'locks.js', 'hood.js', 'reader.js', 'figures.js', 'page.js'];

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n').trimEnd();
const chapter = (name) => source(`${CHAPTER}/${name}`);
const dictionary = (name) => JSON.parse(chapter(`en/${name}.json`));

/** Ставит на место {{имени}} то, что вернёт part(имя). */
const fill = (template, part) => template.replace(/\{\{([\w.-]+)\}\}/g, (_, name) => part(name));

/** Скрипт на обоих языках: каждая фраза в нём выбирается по константе EN. */
export const chapterScript = (name) => (SPEAKING.includes(name) ? translateScript(chapter(name), dictionary(name)) : chapter(name));

function chapterPart(name) {
  if (name === 'lang.js') return source(name);
  if (name === 'english.html') return translateHtml(chapter('body.html'), dictionary('body.html'));
  return name.endsWith('.js') ? chapterScript(name) : chapter(name);
}

/** Путь в docs/ → текст страницы. */
export const buildPages = () => ({
  'index.html': `${fill(source('home.html'), source)}\n`,
  [`${CHAPTER}/index.html`]: `${fill(chapter('shell.html'), chapterPart)}\n`,
});
