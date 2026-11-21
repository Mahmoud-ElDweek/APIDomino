import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import type { Job } from "bullmq";
import { runAnalysis } from "./analysis-runner.js";
import type { Prisma } from "./generated/prisma/client.js";
import { PrismaService } from "./prisma.service.js";
import { settings } from "./settings.js";

/** BullMQ worker: runs core.analyze() for one analysis and stores the report. One job at a time. */
@Processor(settings.queue, { concurrency: 1 })
export class AnalysisProcessor extends WorkerHost {
  private readonly logger = new Logger(AnalysisProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job<{ analysisId: string }>): Promise<void> {
    const id = job.data.analysisId;
    const analysis = await this.prisma.analysis.findUnique({ where: { id }, include: { project: true } });
    if (!analysis) return;
    await this.prisma.analysis.update({ where: { id }, data: { status: "running", startedAt: new Date() } });
    try {
      const { report, diagnostics } = await runAnalysis({
        rootPath: analysis.project.rootPath,
        configYaml: analysis.project.config,
        baseSpec: analysis.baseSpec,
        headSpec: analysis.headSpec,
        baseName: analysis.baseName,
        headName: analysis.headName,
        runTests: analysis.runTests,
      });
      await this.prisma.analysis.update({
        where: { id },
        data: {
          status: "done",
          report: report as unknown as Prisma.InputJsonValue,
          diagnostics: diagnostics as unknown as Prisma.InputJsonValue,
          finishedAt: new Date(),
        },
      });
      this.logger.log(`analysis ${id}: ${report.summary.verdict}`);
    } catch (err) {
      this.logger.error(`analysis ${id} failed: ${(err as Error).message}`);
      await this.prisma.analysis.update({
        where: { id },
        data: { status: "failed", error: (err as Error).message, finishedAt: new Date() },
      });
    }
  }
}
