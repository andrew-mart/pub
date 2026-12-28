# pub.martyshchen.com

Interactive explainers on software engineering, in Russian. Every page is a single self-contained HTML file: no framework, no build step, no requests to other servers.

Интерактивные разборы, где механизм можно прокрутить по шагам.

| Страница | О чём |
|---|---|
| [Транзакции](https://pub.martyshchen.com/ddia/transactions/) | Глава 7 «Высоконагруженных приложений» Мартина Клеппмана: уровни изоляции, снимки, замки, сериализуемость |

## Как устроена страница о транзакциях

Внутри работает модель базы данных: версии строк, снимки, замки, взаимные блокировки. Она выполняет шаги двух транзакций в любом порядке и показывает, что станет с данными. Модель сверена с живыми PostgreSQL 18.6, SQL Server 2022 и MySQL 8.4, подробности на самой странице в разделе «О странице».

Код лежит прямо в HTML, в отдельных `<script id="…">`: `model` считает, `stories`, `reader` и `locks` рассказывают, `page` рисует. Тесты вырезают нужные скрипты из страницы и запускают их в Node:

```bash
node --test
```

## Папки

- `docs/` — то, что видно на сайте, его раздаёт GitHub Pages.
- `tests/` — тесты страниц.
- `scripts/publish.mjs` — делает из рабочей версии страницы публичную.

Шрифты Oswald, Golos Text и JetBrains Mono встроены под SIL Open Font License 1.1, текст лицензии — в `docs/assets/fonts-license.txt`.
