/**
 * Двуязычная сборка. Русский текст остаётся прямо в исходниках, перевод лежит в словаре парами «фраза — перевод».
 * Инструмент сам находит фразы и ставит на место каждой выбор по константе EN. Фраза без перевода останавливает сборку.
 */
import { parse } from 'acorn';

/** Русские буквы, знак рубля и русский формат чисел: всё, что читатель другого языка увидит чужим. */
const RUSSIAN = /[а-яё₽]|ru-RU/i;
const RUSSIAN_THOUSANDS = /\d(?:[ \u00A0\u202F]|&nbsp;)\d{3}(?!\d)/;
const TAG = /<!--[\s\S]*?-->|<\/?([a-zA-Z][\w-]*)((?:[^<>"]|"[^"]*")*)>/g;
/** Теги внутри предложения: переводчику нужна вся фраза, а не её обрывки. */
const INLINE = new Set(['a', 'b', 'br', 'code', 'em', 'nobr', 'span', 'strong', 'sub', 'sup']);

/* ---------- Где в тексте с тегами стоят фразы ---------- */

const withoutTags = (text) => text.replace(TAG, '');

/** Тег, в который завёрнута вся фраза, к ней не относится: <b>Пауза</b> переводится как «Пауза». */
function unwrap(text, start, end) {
  const whole = /^<([a-zA-Z][\w-]*)(?:[^<>"]|"[^"]*")*>([\s\S]*)<\/\1>$/.exec(text.slice(start, end));
  if (whole === null) return { start, end };
  const [, name, inner] = whole;
  let depth = 0;
  for (const [tag, tagName] of inner.matchAll(TAG)) {
    if (tagName !== name) continue;
    depth += tag.startsWith('</') ? -1 : 1;
    if (depth < 0) return { start, end };
  }
  const innerStart = end - `</${name}>`.length - inner.length;
  return trimmed(text, innerStart, innerStart + inner.length);
}

function trimmed(text, start, end) {
  const piece = text.slice(start, end);
  const from = start + (piece.length - piece.trimStart().length);
  const to = end - (piece.length - piece.trimEnd().length);
  return from < to ? unwrap(text, from, to) : { start: from, end: from };
}

function textPiece(text, start, end) {
  const piece = trimmed(text, start, end);
  const content = withoutTags(text.slice(piece.start, piece.end));
  return { ...piece, isPhrase: RUSSIAN.test(content) || RUSSIAN_THOUSANDS.test(content) };
}

/** Делит текст на куски между блочными тегами и на значения атрибутов. Куски без перевода тоже возвращает: внутри них бывают вставки. */
function piecesOf(text) {
  const pieces = [];
  let start = 0;
  for (const match of text.matchAll(TAG)) {
    const [tag, name, attributes] = match;
    for (const attribute of (attributes ?? '').matchAll(/([\w-]+)="([^"]*)"/g)) {
      const at = match.index + tag.indexOf(attributes) + attribute.index + attribute[1].length + 2;
      pieces.push({ start: at, end: at + attribute[2].length, isPhrase: RUSSIAN.test(attribute[2]) });
    }
    if (name !== undefined && INLINE.has(name.toLowerCase())) continue;
    pieces.push(textPiece(text, start, match.index));
    start = match.index + tag.length;
  }
  pieces.push(textPiece(text, start, text.length));
  return pieces.filter((piece) => piece.end > piece.start);
}

/* ---------- Скрипты ---------- */

/** Вставки ${…} на время разбора заменяются одним знаком, чтобы теги и предложения оставались целыми. */
const HOLE = '\uE000';

/** Текст шаблона без вставок и для каждого его знака — место в исходнике. */
function maskTemplate({ quasis }, source) {
  let text = '';
  const places = [];
  quasis.forEach((quasi, index) => {
    for (let at = quasi.start; at < quasi.end; at += 1) {
      text += source[at];
      places.push(at);
    }
    if (index === quasis.length - 1) return;
    text += HOLE;
    places.push(quasi.end);
  });
  places.push(quasis.at(-1).end);
  return { text, places };
}

/** Перевод уже лежит в словаре готовым куском шаблона, поэтому вставки в нём можно переставлять как угодно. */
const choice = (english, russian) => `\${EN ? \`${english}\` : \`${russian}\`}`;
const asTemplate = (text) => text.replace(/[\\`]|\$\{/g, '\\$&');

/** Все места скрипта, где стоит русский текст: откуда и докуда, сама фраза и чем её заменить. */
function placesInScript(source) {
  const places = [];

  function visitString(node) {
    if (!RUSSIAN.test(node.value)) return;
    if (!/<[a-zA-Z/]/.test(node.value)) {
      places.push({ start: node.start, end: node.end, phrases: [node.value], render: ([english]) => `(EN ? ${JSON.stringify(english)} : ${source.slice(node.start, node.end)})` });
      return;
    }
    const pieces = piecesOf(node.value).filter(({ isPhrase }) => isPhrase).sort((a, b) => a.start - b.start);
    const phrases = pieces.map(({ start, end }) => node.value.slice(start, end));
    const render = (english) => {
      let [result, from] = ['', 0];
      pieces.forEach(({ start, end }, index) => {
        result += asTemplate(node.value.slice(from, start)) + choice(english[index], asTemplate(phrases[index]));
        from = end;
      });
      return `\`${result}${asTemplate(node.value.slice(from))}\``;
    };
    places.push({ start: node.start, end: node.end, phrases, render });
  }

  /** Имя поля тоже бывает русским: по нему ищут картинку или его показывают. В квадратных скобках имя можно выбирать. */
  function visitProperty(node) {
    const name = node.key.type === 'Identifier' ? node.key.name : node.key.value;
    if (!node.computed && RUSSIAN.test(name)) places.push({ start: node.key.start, end: node.key.end, phrases: [name], render: ([english]) => `[EN ? ${JSON.stringify(english)} : ${JSON.stringify(name)}]` });
    else visit(node.key);
    visit(node.value);
  }

  function visitTemplate(node) {
    const { text, places: at } = maskTemplate(node, source);
    const taken = new Set();
    for (const { start, end, isPhrase } of piecesOf(text)) {
      if (!isPhrase) continue;
      const [from, to] = [at[start], text[end - 1] === HOLE ? node.expressions[text.slice(0, end).split(HOLE).length - 2].end + 1 : at[end - 1] + 1];
      const phrase = source.slice(from, to);
      places.push({ start: from, end: to, phrases: [phrase], render: ([english]) => choice(english, phrase) });
      for (let index = start; index < end; index += 1) if (text[index] === HOLE) taken.add(text.slice(0, index + 1).split(HOLE).length - 2);
    }
    /** Вставка внутри фразы переводится вместе с ней, остальные разбираются отдельно. */
    node.expressions.forEach((expression, index) => { if (!taken.has(index)) visit(expression); });
  }

  function visit(node) {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node === null || typeof node !== 'object' || typeof node.type !== 'string') return;
    if (node.type === 'Literal' && typeof node.value === 'string') visitString(node);
    else if (node.type === 'TemplateLiteral') visitTemplate(node);
    else if (node.type === 'Property') visitProperty(node);
    else Object.values(node).forEach(visit);
  }

  visit(parse(source, { ecmaVersion: 'latest', sourceType: 'script' }));
  return places.sort((a, b) => a.start - b.start);
}

export const phrasesOfScript = (source) => placesInScript(source).flatMap(({ phrases }) => phrases);

/* ---------- Подстановка ---------- */

/** Ищет перевод и помнит, для каких фраз его не нашлось и какие пары не пригодились: полезнее узнать обо всех сразу. */
function lookup(dictionary) {
  const pairs = new Map(dictionary);
  const unused = new Set(pairs.keys());
  const missing = [];
  return {
    translate(phrase) {
      if (!pairs.has(phrase)) missing.push(phrase);
      unused.delete(phrase);
      return pairs.get(phrase) ?? '';
    },
    assertExact() {
      if (missing.length > 0) throw new Error(`Нет перевода для фраз, ${missing.length}:\n${missing.join('\n')}`);
      if (unused.size > 0) throw new Error(`Этих фраз на странице больше нет, ${unused.size}:\n${[...unused].join('\n')}`);
    },
  };
}

export function translateScript(source, dictionary) {
  const { translate, assertExact } = lookup(dictionary);
  let [result, from] = ['', 0];
  for (const { start, end, phrases, render } of placesInScript(source)) {
    result += source.slice(from, start) + render(phrases.map(translate));
    from = end;
  }
  assertExact();
  return result + source.slice(from);
}

/* ---------- Разметка ---------- */

/** Части с пометкой data-only="ru" другим читателям не нужны: например, список неточностей русского перевода книги. */
function withoutRussianOnly(html) {
  const opening = /<([a-z]+)[^<>]*\sdata-only="ru"[^<>]*>/.exec(html);
  if (opening === null) return html;
  const [, name] = opening;
  let depth = 0;
  for (const match of html.slice(opening.index).matchAll(TAG)) {
    const [tag, tagName] = match;
    if (tagName !== name) continue;
    depth += tag.startsWith('</') ? -1 : 1;
    if (depth === 0) return withoutRussianOnly(html.slice(0, opening.index) + html.slice(opening.index + match.index + tag.length));
  }
  throw new Error(`Не нашёл конец части только для русских читателей: ${opening[0]}`);
}

const placesInHtml = (html) => piecesOf(html).filter(({ isPhrase }) => isPhrase).sort((a, b) => a.start - b.start);

export function phrasesOfHtml(source) {
  const html = withoutRussianOnly(source);
  return placesInHtml(html).map(({ start, end }) => html.slice(start, end));
}

/** Готовая страница на другом языке: в разметке, в отличие от скриптов, выбор делать негде. */
export function translateHtml(source, dictionary) {
  const html = withoutRussianOnly(source);
  const { translate, assertExact } = lookup(dictionary);
  let [result, from] = ['', 0];
  for (const { start, end } of placesInHtml(html)) {
    result += html.slice(from, start) + translate(html.slice(start, end));
    from = end;
  }
  assertExact();
  return result + html.slice(from);
}
