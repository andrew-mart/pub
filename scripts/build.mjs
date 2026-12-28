// Собирает сайт: node scripts/build.mjs. Если у фразы нет перевода, останавливается и ничего не пишет.
import { writeFileSync } from 'node:fs';
import { buildPages } from './pages.mjs';

for (const [path, html] of Object.entries(buildPages())) {
  writeFileSync(new URL(`../docs/${path}`, import.meta.url), html);
  console.log(`docs/${path}: ${Math.round(Buffer.byteLength(html) / 1024)} КБ`);
}
