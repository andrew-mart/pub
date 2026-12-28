/** Язык страницы: чистые правила, общие для всех страниц сайта. */
const Lang = (() => {
  const KNOWN = ['ru', 'en'];

  /** Язык из адреса главнее всего. Без него решают языки браузера, а внутри чужого приложения адрес читателю не виден, и там по умолчанию русский. */
  function pick({ search, languages, isFramed }) {
    const asked = new URLSearchParams(search).get('lang');
    if (KNOWN.includes(asked)) return asked;
    return isFramed || languages.some((language) => language.startsWith('ru')) ? 'ru' : 'en';
  }

  /** Тот же адрес на другом языке: раздел и чужие параметры остаются. */
  function address(href, lang) {
    const url = new URL(href);
    url.searchParams.set('lang', lang);
    return url.href;
  }

  return { pick, address };
})();
