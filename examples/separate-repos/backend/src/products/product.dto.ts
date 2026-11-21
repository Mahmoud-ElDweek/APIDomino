import { ApiProperty } from "@nestjs/swagger";

/** The product returned by GET /products/{id}. Renaming a field here is a breaking API change. */
export class ProductDto {
  @ApiProperty({ type: Number, description: "Product id" })
  id!: number;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: Number, description: "Price in EUR" })
  price!: number;
}
