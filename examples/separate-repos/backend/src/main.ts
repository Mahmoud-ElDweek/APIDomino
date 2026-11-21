import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "./app.module.js";
import { buildOpenApi } from "./openapi.js";

const app = await NestFactory.create(AppModule);
// Swagger UI at /docs, the spec at /docs-json (API Domino's url source finds either).
SwaggerModule.setup("docs", app, buildOpenApi(app));
await app.listen(Number(process.env.PORT ?? 3002));
