import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { settings } from "./settings.js";

const app = await NestFactory.create(AppModule);
app.enableCors({ origin: settings.webOrigin });
app.enableShutdownHooks();
await app.listen(settings.port);
console.log(`API Domino API listening on http://localhost:${settings.port}`);
