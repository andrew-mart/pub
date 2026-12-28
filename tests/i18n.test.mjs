// Проверка инструмента перевода: фразы достаются из скриптов и разметки, а перевод встаёт ровно на их место.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phrasesOfHtml, phrasesOfScript, translateHtml, translateScript } from '../scripts/i18n.mjs';

/** Выполняет переведённый скрипт на обоих языках. */
const speak = (source, dictionary, values = {}) => [true, false].map((EN) => new Function('EN', ...Object.keys(values), `return ${translateScript(source, dictionary)}`)(EN, ...Object.values(values)));

test('script_Should_SpeakBothLanguages_When_AStringHasATranslation', () => {
  assert.deepEqual(phrasesOfScript(`['ждёт', 'COMMIT']`), ['ждёт']);
  assert.deepEqual(speak(`['ждёт', 'COMMIT']`, [['ждёт', "it's waiting"]]), [["it's waiting", 'COMMIT'], ['ждёт', 'COMMIT']]);
});

test('script_Should_TranslateAWholeSentence_When_ATemplateHasNoMarkup', () => {
  const source = '`Касса ${n + 1} ждёт, пока закончит ${other}.`';
  const dictionary = [['Касса ${n + 1} ждёт, пока закончит ${other}.', 'Until ${other} is done, desk ${n + 1} waits.']];

  assert.deepEqual(speak(source, dictionary, { n: 0, other: 'T2' }), ['Until T2 is done, desk 1 waits.', 'Касса 1 ждёт, пока закончит T2.']);
});

test('script_Should_TranslateOnlyTheTextBetweenTags_When_ATemplateIsMarkup', () => {
  const source = '`<p class="${tone}">Ждала <strong>${time} с</strong></p><button aria-label="Шаг назад">${icon}</button><i>${isOver ? \'всё\' : \'ещё нет\'}</i>`';

  assert.deepEqual(phrasesOfScript(source), ['Ждала <strong>${time} с</strong>', 'Шаг назад', 'всё', 'ещё нет']);
  const dictionary = [['Ждала <strong>${time} с</strong>', 'Waited <strong>${time} s</strong>'], ['Шаг назад', 'Step back'], ['всё', 'all'], ['ещё нет', 'not yet']];
  const [english, russian] = speak(source, dictionary, { tone: 'one', time: 3, icon: '←', isOver: false });
  assert.equal(english, '<p class="one">Waited <strong>3 s</strong></p><button aria-label="Step back">←</button><i>not yet</i>');
  assert.equal(russian, '<p class="one">Ждала <strong>3 с</strong></p><button aria-label="Шаг назад">←</button><i>ещё нет</i>');
});

test('script_Should_KeepMarkup_When_AStringLiteralContainsTags', () => {
  const source = `'<p class="nobody">цен пока нет</p>'`;

  assert.deepEqual(speak(source, [['цен пока нет', 'no prices yet']]), ['<p class="nobody">no prices yet</p>', '<p class="nobody">цен пока нет</p>']);
});

test('script_Should_TranslateMoneyAndNumberFormat_When_ThereAreNoRussianLetters', () => {
  const source = "({ price: `${amount.toLocaleString('ru-RU')} ₽`, seats: count.toLocaleString('ru-RU'), sql: 'UPDATE price' })";

  assert.deepEqual(phrasesOfScript(source), ["${amount.toLocaleString('ru-RU')} ₽", 'ru-RU']);
  const dictionary = [["${amount.toLocaleString('ru-RU')} ₽", "₽${amount.toLocaleString('en-US')}"], ['ru-RU', 'en-US']];
  const [english, russian] = speak(source, dictionary, { amount: 6000, count: 2000 });
  assert.deepEqual(english, { price: '₽6,000', seats: '2,000', sql: 'UPDATE price' });
  assert.deepEqual(russian, { price: '6\u00a0000 ₽', seats: '2\u00a0000', sql: 'UPDATE price' });
});

test('script_Should_TranslateFieldNames_When_TheyAreRussian', () => {
  const source = "({ комедия: 1, 'без звука': 2, film: 3 })";

  assert.deepEqual(phrasesOfScript(source), ['комедия', 'без звука']);
  assert.deepEqual(speak(source, [['комедия', 'comedy'], ['без звука', 'silent']]), [{ comedy: 1, silent: 2, film: 3 }, { комедия: 1, 'без звука': 2, film: 3 }]);
});

test('script_Should_NameEveryPhraseWithoutATranslation', () => {
  assert.throws(() => translateScript(`['ждёт', 'готово', 'ok']`, [['ждёт', 'waits']]), /готово/);
});

test('translation_Should_BeRefused_When_NothingUsesItAnymore', () => {
  assert.throws(() => translateScript(`['ждёт']`, [['ждёт', 'waits'], ['прежняя фраза', 'old phrase']]), /прежняя фраза/);
  assert.throws(() => translateHtml('<p>Раз</p>', [['Раз', 'One'], ['прежний абзац', 'old paragraph']]), /прежний абзац/);
});

test('script_Should_LeaveCommentsAlone', () => {
  const source = `/** Пояснение для автора. */ 'ждёт'`;

  assert.deepEqual(phrasesOfScript(source), ['ждёт']);
});

test('html_Should_KeepAParagraphWhole_When_ItHasLinksAndTermsInside', () => {
  const html = '<h2>Фантом</h2>\n<p>Это <strong>фантом</strong> (<span lang="en">phantom</span>). <a href="#ssi">Дальше</a></p>\n<ul><li>Раз</li><li>200</li></ul><figure aria-label="Схема"></figure>';

  assert.deepEqual(phrasesOfHtml(html), ['Фантом', 'Это <strong>фантом</strong> (<span lang="en">phantom</span>). <a href="#ssi">Дальше</a>', 'Раз', 'Схема']);
  const english = translateHtml(html, [['Фантом', 'Phantom'], ['Это <strong>фантом</strong> (<span lang="en">phantom</span>). <a href="#ssi">Дальше</a>', 'This is a <strong>phantom</strong>. <a href="#ssi">Next</a>'], ['Раз', 'One'], ['Схема', 'Diagram']]);
  assert.equal(english, '<h2>Phantom</h2>\n<p>This is a <strong>phantom</strong>. <a href="#ssi">Next</a></p>\n<ul><li>One</li><li>200</li></ul><figure aria-label="Diagram"></figure>');
});

test('html_Should_TranslateNumbers_When_ThousandsAreSplitTheRussianWay', () => {
  const html = '<td>9 000</td><td>10&nbsp;000</td><td>40001</td><td>101:101:</td>';

  assert.deepEqual(phrasesOfHtml(html), ['9 000', '10&nbsp;000']);
});

test('html_Should_LeaveOutPartsMeantOnlyForRussianReaders', () => {
  const html = '<p>Раз</p>\n<div class="note" data-only="ru"><div>Опечатка <b>перевода</b></div><br></div>\n<p>Два</p>';

  assert.deepEqual(phrasesOfHtml(html), ['Раз', 'Два']);
  assert.equal(translateHtml(html, [['Раз', 'One'], ['Два', 'Two']]), '<p>One</p>\n\n<p>Two</p>');
});

test('html_Should_NameEveryPhraseWithoutATranslation', () => {
  assert.throws(() => translateHtml('<p>Раз</p><p>Два</p>', [['Раз', 'One']]), /Два/);
});
