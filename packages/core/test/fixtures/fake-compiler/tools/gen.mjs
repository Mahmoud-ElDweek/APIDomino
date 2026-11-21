// Fake code generator: writes the property names declared in an OpenAPI YAML spec as JSON.
// Usage: node gen.mjs <spec> <out>
import { readFileSync, writeFileSync } from "node:fs";
const [spec, out] = process.argv.slice(2);
const text = readFileSync(spec, "utf8");
const names = [...text.matchAll(/^\s+(\w+):\r?\n\s+type:/gm)].map((m) => m[1]);
writeFileSync(out, JSON.stringify([...new Set(names)]));
