import { Controller, Get, NotFoundException, Param, ParseIntPipe } from "@nestjs/common";
import { ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiTags } from "@nestjs/swagger";
import { ProductDto } from "./product.dto.js";

const PRODUCTS: ProductDto[] = [{ id: 42, name: "Domino Set", price: 19.99 }];

@ApiTags("products")
@Controller("products")
export class ProductsController {
  @Get(":id")
  @ApiParam({ name: "id", type: Number })
  @ApiOkResponse({ type: ProductDto, description: "The product", example: PRODUCTS[0] })
  @ApiNotFoundResponse({ description: "No such product" })
  getProduct(@Param("id", ParseIntPipe) id: number): ProductDto {
    const product = PRODUCTS.find((p) => p.id === id);
    if (!product) throw new NotFoundException();
    return product;
  }
}
