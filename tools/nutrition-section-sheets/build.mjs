// Writes BHWcrewOS-latest/provider/nutrition-section-sheets.mjs from the section reference sheets (one markdown table per section).
// Only the lines the nutrition plan points to are copied, in our own words, each with the book it came from.
// Use: node tools/nutrition-section-sheets/build.mjs <folder with the sheets>
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const provider = new URL("../../BHWcrewOS-latest/provider/", import.meta.url);
const folder = process.argv[2];
if (!folder) throw new Error("Give the folder that holds the section sheets.");

const lines = new Map();
for (const file of (await readdir(folder)).filter((f) => f.endsWith(".md"))) {
  for (const row of (await readFile(path.join(folder, file), "utf8")).split("\n")) {
    const cells = row.split("|").map((c) => c.trim());
    if (cells.length < 9 || !/^[A-Z]{3,4}-\d{3}$/.test(cells[1])) continue;
    lines.set(cells[1], { line: cells[4].replace(/ \([A-Z]{3,4}-\d{3}\)/g, ""), source: cells[5], gap: cells[3] === "gap" });
  }
}
const code = (await Promise.all(["nutrition-patient-plan.mjs", "nutrition-plan-rules.mjs"].map((f) => readFile(new URL(f, provider), "utf8")))).join("\n");
const used = [...new Set(code.match(/\b(?:GUT|BSW|KID|FOOD|SUP|IMM|LAB|HOR)-\d{3}\b/g))].sort();
const unknown = used.filter((id) => !lines.has(id));
if (unknown.length) throw new Error(`Not in the sheets: ${unknown.join(", ")}`);
const out = `// Made by tools/nutrition-section-sheets/build.mjs from the section reference sheets. Don't edit by hand.
// id: [the line in our own words, the book it came from]. A gap is something the section's assigned books don't cover.
export const SHEETS = Object.freeze({
${used.filter((id) => !lines.get(id).gap).map((id) => `  "${id}": ${JSON.stringify([lines.get(id).line, lines.get(id).source])},`).join("\n")}
});
export const GAPS = Object.freeze({
${used.filter((id) => lines.get(id).gap).map((id) => `  "${id}": ${JSON.stringify(lines.get(id).line)},`).join("\n")}
});
`;
await writeFile(new URL("nutrition-section-sheets.mjs", provider), out);
console.log(`${used.length} lines used of ${lines.size} in the sheets`);
