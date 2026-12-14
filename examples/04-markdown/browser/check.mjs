// The gallery CI installs Playwright once, in example 01.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { start } from "../../../lib/serve.mjs";

const { chromium } = createRequire(
  new URL("../../01-wasm-extract/package.json", import.meta.url),
)("playwright");
const cases = [
  ["#runbook", "outbox"],
  ["#context", "ADR-12"],
  ["#memory", "npm"],
  ["#links", "Guide"],
  ["#okf", "gross-margin"],
  ["?exercise=mixed", "queu"],
  ["?exercise=rename", "payment-queue"],
  ["?exercise=search", "0155"],
  ["?exercise=history", "proposed"],
  ["?exercise=conflict", "pnpm"],
  ["?exercise=chain", "ADR-19"],
  ["?exercise=aspect", "storage"],
  ["?exercise=obsidian", "Trails.md"],
];

const server = await start({ example: "04-markdown" });
let browser;
try {
  browser = await chromium.launch();
  for (const width of [1200, 375, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 860 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.base + "adr-report/");
    await page.locator("#paths button").first().waitFor();
    await page.getByText("Skip to decision search").press("Enter");
    assert(await page.locator("#search").evaluate(e => e === document.activeElement));
    await page.locator("#next").click();
    assert.equal(await page.locator("#position").innerText(), "Page 2 of 15");
    const selected = page.locator("#paths button").nth(2);
    await selected.press("Enter");
    assert(await page.locator("#explore").evaluate(e => e === document.activeElement));
    await page.locator("#back").press("Enter");
    assert(await selected.evaluate(e => e === document.activeElement));
    await page.getByRole("button", { name: "Difference" }).click();
    assert(await page.locator("#pager").isHidden());
    assert(await page.locator("#back").isHidden());
    assert.deepEqual(await page.locator("#paths button").allTextContents(), [
      "ADR-0155",
      "ADR-0144",
      "ADR-0176",
    ]);
    const headings = page.locator(
      width < 840 ? "#paths td .field" : "#paths th",
    );
    assert.deepEqual(await headings.allTextContents(), [
      "Citing ADR",
      "Superseded ADR",
      "Missing replacement",
    ]);
    for (const field of await headings.all()) assert(await field.isVisible());
    await page.getByRole("button", { name: "Replacement dates" }).click();
    assert.match(await page.locator("#comparison").innerText(), /84 paths.*47/);
    for (const [key, n] of Object.entries({
      later: 47,
      earlier: 29,
      same: 8,
      unknown: 61,
      all: 145,
    })) {
      await page.locator("#timing").selectOption(key);
      assert.equal(await page.locator("#paths tbody tr").count(), Math.min(10, n));
      assert.match(await page.locator("#summary").innerText(), new RegExp("^" + n + " paths"));
      const seen = new Set();
      for (;;) {
        for (const row of await page.locator("#paths tbody tr").allTextContents()) seen.add(row);
        if (await page.locator("#next").isDisabled()) break;
        await page.locator("#next").click();
      }
      assert.equal(seen.size, n);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    for (const [suffix, answer] of cases) {
      await page.goto(server.base + "playground/" + suffix);
      await page.locator("#run").click();
      await page
        .locator("#status")
        .filter({ hasText: /row|error|failed/i })
        .waitFor();
      assert.ok(
        (await page.locator("#results").innerText()).includes(answer),
        suffix,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        suffix,
      );
      assert.ok(
        await page
          .locator("#results")
          .evaluate((e) => e.scrollWidth <= e.clientWidth),
        suffix,
      );
      if (width < 400) {
        assert.ok(
          await page
            .locator("#note")
            .evaluate((e) => parseFloat(getComputedStyle(e).fontSize) >= 16),
        );
        assert.ok(await page.locator("td .field").first().isVisible());
      }
      if (suffix.includes("obsidian")) {
        const option = page.locator('#path option[value="Note/n0002.md"]');
        assert.match(await option.textContent(), /Maps\/Trails.md/);
      }
      const labels = await page.locator("#network").evaluate((graph) => {
        const labels = [...graph.querySelectorAll(".edge-label")];
        for (const t of labels) {
          const font =
            parseFloat(getComputedStyle(t).fontSize) * t.getScreenCTM().a;
          if (graph.clientWidth < 510 && font < 12)
            throw new Error("Small label " + font);
        }
        const boxes = labels.map((t) => t.getBBox());
        for (const path of graph.querySelectorAll("path[marker-end]")) {
          const length = path.getTotalLength();
          for (let i = 0; i <= length; i++) {
            const { x, y } = path.getPointAtLength(i);
            const hit = boxes.findIndex(
              (b) =>
                x >= b.x &&
                x <= b.x + b.width &&
                y >= b.y &&
                y <= b.y + b.height,
            );
            if (hit >= 0)
              throw new Error("Line crosses " + labels[hit].textContent);
          }
        }
        return labels.map((t) => t.textContent);
      });
      if (suffix === "#context")
        assert.deepEqual(labels.sort(), [
          "REFERENCES",
          "SUPERSEDES",
          "SUPERSEDES",
        ]);
      const run = async (name, rows) => {
        if (name) await page.locator("#example").selectOption(name);
        await page.locator("#run").click();
        await page
          .locator("#status")
          .filter({ hasText: /row|error|failed/i })
          .waitFor();
        assert.match(
          await page.locator("#status").innerText(),
          new RegExp("^" + rows + " row"),
          suffix,
        );
      };
      if (suffix === "#runbook") {
        await page.locator("#matches summary").click();
        await page
          .locator("#routes button.edge")
          .filter({ hasText: "SUPERSEDES" })
          .click();
        assert.equal(
          await page.locator("#path").inputValue(),
          "Decision/outbox.md",
        );
        assert.equal(
          await page
            .locator("#note")
            .evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd)),
          "[[Decision/queue]]",
        );
      }
      if (suffix === "#context") {
        assert.deepEqual(
          await page.locator("#routes .edge").allTextContents(),
          ["GOVERNS", "SUPERSEDES", "REFERENCES", "VERIFIES"],
        );
        await page.locator("#matches summary").click();
      }
      if (suffix === "#runbook") {
        assert.ok(
          await page.locator("#note").evaluate((e) => {
            const { top, bottom } = e.getBoundingClientRect();
            return top >= 0 && bottom <= innerHeight;
          }),
        );
        if (width < 400) {
          await page.locator("#toggle-query").click();
          assert.ok(await page.locator("#cypher").isHidden());
          await page.locator("#toggle-query").click();
        }
        await page.locator("#back").click();
        assert.ok(
          await page
            .locator("#note")
            .evaluate((e) => e === document.activeElement),
        );
      }
      if (suffix === "#okf") {
        await page.locator("#original").click();
        await run("Metric policies", 3);
        await run("Count notes and links", 1);
        assert.deepEqual(await page.locator("tbody td").allTextContents(), [
          "9",
          "0",
        ]);
        await page.locator("#projected").click();
        assert.equal(await page.locator("#example").inputValue(), "Count notes and links");
        await run(null, 1);
        assert.deepEqual(await page.locator("tbody td").allTextContents(), [
          "9",
          "22",
        ]);
        await page.locator("#example").selectOption("Retired metrics");
      }
      if (suffix.includes("history") || suffix.includes("search")) {
        await page.locator("#matches summary").click();
        await page.locator("#routes button.edge").filter({hasText: "SUPERSEDES"}).last().click();
        const selection = await page.locator("#note").evaluate((note) => ({
          text: note.value.slice(note.selectionStart, note.selectionEnd),
          scroll: note.scrollTop,
        }));
        assert.equal(selection.text, "[[adr/0144-graph-examples-differential-suite]]");
        assert(selection.scroll > 0, "Scroll to the link below the wrapped title");
      }
      if (suffix.includes("history")) {
        await run("Missing at least one", 0);
      }
      if (suffix.includes("conflict")) {
        await run("Omit inner scope", 0);
        await run("Recall", 1);
      }
      const expected = {
        "#runbook": [1, 0, 0],
        "#context": [1],
        "#memory": [1, 2],
        "#links": [2],
        "#okf": [0],
        "?exercise=mixed": [2, 1],
        "?exercise=history": [1],
        "?exercise=conflict": [2],
        "?exercise=rename": [3, 2],
        "?exercise=search": [0],
        "?exercise=chain": [1],
        "?exercise=aspect": [2],
        "?exercise=obsidian": [0],
      }[suffix];
      const changes = page.locator("#changes button");
      assert.equal(await changes.count(), expected.length);
      for (const [index, count] of expected.entries()) {
        await changes.nth(index).click();
        if (suffix.includes("history") && width < 400) {
          assert(await page.locator("#note").evaluate((e) => e.scrollTop > 0));
        }
        if (suffix.includes("conflict") || (suffix === "#memory" && index === 1)) {
          assert.match(await page.locator("#status").innerText(), /cli.*instead of pnpm/);
        }
        if (suffix.includes("aspect")) {
          assert.match(await page.locator("#status").innerText(), /still describes delivery/);
        }
        assert.ok(await changes.nth(index).isDisabled());
        await run(null, count);
        assert.match(
          await page.locator("#status").innerText(),
          /Previously|Values changed|Same rows/,
        );
      }
      if (suffix === "#okf") {
        await page.locator("#original").click();
        await page.locator("#projected").click();
        await run(null, 0);
      }
      if (suffix === "#memory" || suffix.includes("conflict")) {
        assert.match(await page.locator("#status").innerText(), /blocks recall/);
        await run("Conflicts", 1);
      }
      if (suffix.includes("history")) {
        assert.match(await page.locator("#results").innerText(), /0155.*0144.*0176/s);
        await run("Missing all", 0);
      }
      if (suffix.includes("mixed")) {
        await run("Inconsistent status", 1);
        await run("Stale runbooks", 1);
      }
      if (suffix === "#runbook") await run("Check every target", 1);
      if (suffix === "#context") {
        assert.deepEqual(
          await page.locator("#routes .edge").allTextContents(),
          ["GOVERNS", "SUPERSEDES", "REFERENCES"],
        );
        assert.match(await page.locator("#status").innerText(), /no linked test/);
        await run("Requirements without tests", 1);
      }
      if (suffix.includes("aspect")) await run("Delivery guidance", 0);
      if (suffix.includes("chain")) await run("Check every step", 0);
      await page.locator("#reset").click();
      assert.ok(await changes.first().isEnabled());
      if (suffix === "#memory") {
        await changes.last().click();
        await run("Recall", 1);
        assert.match(
          await page.locator("#status").innerText(),
          /Bun is active/,
        );
        await changes.first().click();
        await run("Conflicts", 1);
      }
    }
    // A second deep link in the same tab only changes the fragment.
    await page.goto(server.base + "playground/#runbook");
    await page.locator('[data-id="runbook"][aria-pressed="true"]').waitFor();
    await page.locator("#note").fill("Keep this edit");
    await page.goto(server.base + "playground/#memory");
    await page.locator('[data-id="memory"][aria-pressed="true"]').waitFor();
    await page.locator('[data-id="runbook"]').click();
    assert.equal(new URL(page.url()).hash, "#runbook");
    assert.equal(await page.locator("#note").inputValue(), "Keep this edit");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width + "px: five datasets and eight exercises passed");
  }
} finally {
  await browser?.close();
  await server.close();
}
