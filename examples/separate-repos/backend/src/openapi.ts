import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";

/** The OpenAPI document of this API, built from the controllers and DTOs. */
export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder().setTitle("Demo Shop API").setVersion("1.0.0").build();
  return SwaggerModule.createDocument(app, config, { operationIdFactory: (_controller, method) => method });
}
