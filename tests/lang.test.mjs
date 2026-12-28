// Проверка правил языка: на каком языке открыть страницу и какой адрес у неё на другом языке.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const Lang = new Function(`${readFileSync(new URL('../src/lang.js', import.meta.url), 'utf8')}\nreturn Lang;`)();

/** Человек открыл адрес сам, а не через другое приложение. */
const opened = ({ search = '', languages = ['en-US'], isFramed = false }) => Lang.pick({ search, languages, isFramed });

test('language_Should_ComeFromTheAddress_When_ItIsNamedThere', () => {
  assert.equal(opened({ search: '?lang=en', languages: ['ru-RU', 'ru'] }), 'en');
  assert.equal(opened({ search: '?utm_source=tg&lang=ru', languages: ['en-US'] }), 'ru');
  assert.equal(opened({ search: '?lang=en', isFramed: true }), 'en');
});

test('language_Should_FollowTheBrowser_When_TheAddressDoesNotNameAKnownOne', () => {
  assert.equal(opened({ languages: ['ru-RU', 'en-US'] }), 'ru');
  assert.equal(opened({ languages: ['en-US', 'ru'] }), 'ru');
  assert.equal(opened({ languages: ['de-DE', 'en'] }), 'en');
  assert.equal(opened({ search: '?lang=de', languages: ['de-DE'] }), 'en');
});

test('language_Should_BeRussian_When_ThePageIsShownInsideAnotherApplication', () => {
  assert.equal(opened({ languages: ['en-US'], isFramed: true }), 'ru');
});

test('address_Should_KeepTheSectionAndOtherParameters_When_TheLanguageChanges', () => {
  assert.equal(Lang.address('https://example.com/a/', 'en'), 'https://example.com/a/?lang=en');
  assert.equal(Lang.address('https://example.com/a/?lang=ru&utm_source=tg#ssi', 'en'), 'https://example.com/a/?lang=en&utm_source=tg#ssi');
});
