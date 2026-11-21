import { BullModule } from "@nestjs/bullmq";
import { Module } from "@nestjs/common";
import { AnalysesController } from "./analyses.controller.js";
import { AnalysisProcessor } from "./analysis.processor.js";
import { PrismaService } from "./prisma.service.js";
import { ProjectsController } from "./projects.controller.js";
import { settings } from "./settings.js";

@Module({
  imports: [BullModule.forRoot({ connection: settings.redis }), BullModule.registerQueue({ name: settings.queue })],
  controllers: [ProjectsController, AnalysesController],
  providers: [PrismaService, AnalysisProcessor],
})
export class AppModule {}
