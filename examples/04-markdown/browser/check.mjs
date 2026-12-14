// The gallery CI installs Playwright once, in example 01.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { start } from '../../../lib/serve.mjs';

const { chromium } = createRequire(new URL('../../01-wasm-extract/package.json', import.meta.url))('playwright');
const cases = [
  ['#runbook', 'outbox'],
  ['#context', 'ADR-12'],
  ['#memory', 'npm'],
  ['#links', 'Guide'],
  ['#okf', 'gross-margin'],
  ['?exercise=mixed', 'queu'],
  ['?exercise=rename', 'payment-queue'],
  ['?exercise=search', '0163'],
  ['?exercise=chain', 'ADR-19'],
  ['?exercise=aspect', 'storage'],
  ['?exercise=obsidian', 'Trails.md'],
];

const server = await start({ example: '04-markdown' });
let browser;
try {
  browser = await chromium.launch();
  for (const width of [1200, 375, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    for (const [suffix, answer] of cases) {
      await page.goto(server.base + 'playground/' + suffix);
      await page.locator('#run').click();
      await page.locator('#status').filter({ hasText: /row|error|failed/i }).waitFor();
      assert.ok((await page.locator('#results').innerText()).includes(answer), suffix);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), suffix);
      assert.ok(await page.locator('#results').evaluate(e => e.scrollWidth <= e.clientWidth), suffix);
      if (width < 400) {
        assert.ok(await page.locator('#note').evaluate(e => parseFloat(getComputedStyle(e).fontSize) >= 16));
        assert.ok(await page.locator('td .field').first().isVisible());
      }
      if (suffix.includes('obsidian')) {
        const option = page.locator('#path option[value="Note/n0002.md"]');
        assert.match(await option.textContent(), /Maps\/Trails.md/);
      }
      const labels = await page.locator('#network').evaluate(graph => {
        const labels = [...graph.querySelectorAll('.edge-label')];
        for (const t of labels) {
          const font = parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM().a;
          if (graph.clientWidth < 510 && font < 12) throw new Error('Small label ' + font);
        }
        const boxes = labels.map(t => t.getBBox());
        for (const path of graph.querySelectorAll('path[marker-end]')) {
          const length = path.getTotalLength();
          for (let i = 0; i <= length; i++) {
            const { x, y } = path.getPointAtLength(i);
            const hit = boxes.findIndex(b => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height);
            if (hit >= 0) throw new Error('Line crosses ' + labels[hit].textContent);
          }
        }
        return labels.map(t => t.textContent);
      });
      if (suffix === '#context') assert.deepEqual(labels.sort(), ['REFERENCES', 'SUPERSEDES', 'SUPERSEDES']);
    }
    // A second deep link in the same tab only changes the fragment.
    await page.goto(server.base + 'playground/#runbook');
    await page.locator('[data-id="runbook"][aria-pressed="true"]').waitFor();
    await page.locator('#note').fill('Keep this edit');
    await page.goto(server.base + 'playground/#memory');
    await page.locator('[data-id="memory"][aria-pressed="true"]').waitFor();
    await page.locator('[data-id="runbook"]').click();
    assert.equal(new URL(page.url()).hash, '#runbook');
    assert.equal(await page.locator('#note').inputValue(), 'Keep this edit');
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width + 'px: five datasets and six exercises passed');
  }
} finally {
  await browser?.close();
  await server.close();
}
