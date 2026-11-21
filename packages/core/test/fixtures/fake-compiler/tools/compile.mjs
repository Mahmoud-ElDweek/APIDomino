// Fake compiler: every "use <field>" line in app.txt must name a generated field.
// Prints "<file>:<line>: error: unknown field '<name>'" and exits 1 on errors.
import { readFileSync } from "node:fs";
const fields = new Set(JSON.parse(readFileSync("generated/fields.json", "utf8")));
let errors = 0;
readFileSync("app.txt", "utf8").split(/\r?\n/).forEach((line, i) => {
  const m = /^use (\w+)/.exec(line);
  if (m && !fields.has(m[1])) {
    console.log(`app.txt:${i + 1}: error: unknown field '${m[1]}'`);
    errors++;
  }
});
process.exit(errors ? 1 : 0);
