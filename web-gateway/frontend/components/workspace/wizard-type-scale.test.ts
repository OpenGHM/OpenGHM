import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The wizard's type scale: 12 (secondary), 13 (labels), 14 (values and body), 18 (page and step titles). The lists of
 *  drafts and of runs, the job page and the start screen's two cards (before there is a draft)
 *  are not the wizard and keep their own. */
const ALLOWED = new Set([12, 13, 14, 18]);
const NOT_THE_WIZARD =
  /\.test\.|^(draft-(list|table|search|pager|delete|source)|my-data|job-|list-|log-|snapshot-|run-(details|file|metadata|output|timeline)|cancel|completed|failed|excerpt|publish|session|sign|visibility|live-job|page-header|search-field|segmented|duplicate|workspace)/;

function wizardFiles(): string[] {
  const dir = join(__dirname);
  const top = readdirSync(dir).filter((f) => f.endsWith(".tsx") && !NOT_THE_WIZARD.test(f));
  const inner = readdirSync(join(dir, "model-parameters"))
    .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
    .map((f) => join("model-parameters", f));
  return [...top, ...inner];
}

describe("the wizard's type scale", () => {
  it("uses only 12, 13, 14 and 18 px text", () => {
    const bad: string[] = [];
    for (const file of wizardFiles()) {
      const source = readFileSync(join(__dirname, file), "utf8");
      for (const m of source.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
        if (!ALLOWED.has(Number(m[1]))) bad.push(`${file}: ${m[0]}`);
      }
      // the named sizes that are none of the four: text-base (16), text-xl and up
      for (const m of source.matchAll(/\btext-(base|xl|2xl|3xl|4xl)\b/g)) bad.push(`${file}: ${m[0]}`);
    }
    expect(bad).toEqual([]);
  });
});
