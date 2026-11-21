// Writes the OpenAPI spec to a file without starting the HTTP server, then exits.
// Usage: node dist/scripts/write-spec.js [out-file]   (default: openapi.yaml)
import "reflect-metadata";
import { writeFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import { stringify } from "yaml";
import { AppModule } from "../src/app.module.js";
import { buildOpenApi } from "../src/openapi.js";

const out = process.argv[2] ?? "openapi.yaml";
// create() builds the module graph; it never calls listen(), so no port is opened.
const app = await NestFactory.create(AppModule, { logger: false });
await app.init();
writeFileSync(out, stringify(buildOpenApi(app)), "utf8");
await app.close();
console.log(`wrote ${out}`);
