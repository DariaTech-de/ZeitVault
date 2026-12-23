// J-05: automatisiertes Barrierefreiheits-Audit (axe-core) der
// Mitarbeiter-Oberflaechen. Lokales Werkzeug, kein CI-Gate: Playwright
// kommt aus der Umgebung, axe-core aus den devDependencies.
//
// Nutzung:  node a11y/audit.mjs [baseUrl]
// Voraussetzung: API (AUTH_MODE=dev) und `pnpm start` der Web-App laufen.
//
// Geprueft wird gegen die axe-Tags wcag2a/wcag2aa/wcag21a/wcag21aa
// (automatisierbarer Teil von WCAG 2.1 AA). Das manuelle Audit
// (Screenreader, Tastaturfuehrung, Kontext) ersetzt dieses Skript nicht -
// siehe docs/compliance/BARRIEREFREIHEIT.md.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const BASE = process.argv[2] ?? 'http://localhost:3001';
// Mitarbeiter-Oberflaechen (BFSG-Kontext) inkl. Terminal-Modus.
const PAGES = ['/', '/heute', '/zeitkorrektur', '/abwesenheit', '/konten', '/hilfe', '/kiosk'];

const browser = await chromium.launch();
const page = await browser.newPage();
let totalViolations = 0;

for (const path of PAGES) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () => {
    return await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
  });
  const violations = result.violations;
  totalViolations += violations.length;
  console.log(`\n=== ${path} — ${violations.length} Verstoss/Verstoesse`);
  for (const v of violations) {
    console.log(`  [${v.impact}] ${v.id}: ${v.help}`);
    for (const node of v.nodes.slice(0, 3)) {
      console.log(`      ${node.target.join(' ')}`);
    }
  }
}

await browser.close();
console.log(`\nGesamt: ${totalViolations} Verstoss/Verstoesse auf ${PAGES.length} Seiten.`);
process.exit(totalViolations > 0 ? 1 : 0);
