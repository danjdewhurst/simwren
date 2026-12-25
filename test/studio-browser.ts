import { launchChrome } from "./chrome.ts";
import { runSuite } from "./studio-browser/fixture.ts";
import { layouts } from "./studio-browser/layouts.ts";
import { drafts } from "./studio-browser/drafts.ts";
import { panels } from "./studio-browser/panels.ts";
import { appearance } from "./studio-browser/appearance.ts";
import { mechanics } from "./studio-browser/mechanics.ts";
import { rules } from "./studio-browser/rules.ts";
import { exportsAndTravel } from "./studio-browser/exportsAndTravel.ts";
import { rejoin } from "./studio-browser/rejoin.ts";
import { assets } from "./studio-browser/assets.ts";
import { movement } from "./studio-browser/movement.ts";
import { coop } from "./studio-browser/coop.ts";
import { quests } from "./studio-browser/quests.ts";
import { journey } from "./studio-browser/journey.ts";

const suites = {
  layouts,
  drafts,
  panels,
  appearance,
  mechanics,
  rules,
  exportsAndTravel,
  rejoin,
  assets,
  movement,
  coop,
  quests,
  journey,
};
const requested = process.argv.slice(2);
for (const name of requested) {
  if (!Object.hasOwn(suites, name))
    throw new Error(`Unknown Studio suite: ${name}. Choose ${Object.keys(suites).join(", ")}.`);
}

const browser = await launchChrome({ args: ["--enable-unsafe-swiftshader"] });
try {
  for (const [name, check] of Object.entries(suites)) {
    if (requested.length && !requested.includes(name)) continue;
    console.log(`Studio: ${name}`);
    await runSuite(browser, check);
    console.log(`Passed: ${name}`);
  }
} finally {
  await browser.close();
}
