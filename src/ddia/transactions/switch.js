/** Смена языка без перезагрузки: на место разметки встаёт она же на другом языке, и страница запускается заново. */
(() => {
  const root = document.documentElement;
  const english = document.querySelector('#english');
  /** Разметка снята до запуска скриптов: потом в ней уже нарисованы схемы. */
  const VERSIONS = {
    ru: { title: document.title, markup: document.querySelector('.page').cloneNode(true) },
    en: { title: english.dataset.title, markup: english.content.querySelector('.page') },
  };
  const buttons = [...document.querySelectorAll('[data-lang]')];

  function show(lang) {
    const page = VERSIONS[lang].markup.cloneNode(true);
    page.lang = lang;
    document.querySelector('.page').replaceWith(page);
    root.lang = lang;
    document.title = VERSIONS[lang].title;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.lang === lang));
    /** Язык всегда записан в адресе: ссылку можно скопировать и переслать. */
    if (!isFramed) history.replaceState(history.state, '', Lang.address(location.href, lang));
    startPage(lang === 'en');
  }

  /** Читатель остаётся на том же абзаце: разделы на двух языках устроены одинаково, но высота у них разная. */
  function keepPlace(change) {
    const blocks = [...document.querySelectorAll('main > section > *')];
    const seen = blocks.find((block) => block.getBoundingClientRect().bottom > 0) ?? blocks.at(-1);
    const [{ id }, index, top] = [seen.parentElement, [...seen.parentElement.children].indexOf(seen), seen.getBoundingClientRect().top];
    change();
    const section = document.getElementById(id);
    const same = section.children[index] ?? section.lastElementChild;
    scrollBy({ top: same.getBoundingClientRect().top - top, behavior: 'instant' });
  }

  for (const button of buttons)
    button.addEventListener('click', () => {
      if (button.dataset.lang !== root.lang) keepPlace(() => show(button.dataset.lang));
    });
  show(root.lang);
  buttons[0].parentElement.hidden = false;
  /** Раздел из адреса браузер искал в прежней разметке. */
  if (location.hash !== '') document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'instant' });
})();
