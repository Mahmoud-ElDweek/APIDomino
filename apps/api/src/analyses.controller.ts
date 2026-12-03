import { InjectQueue } from "@nestjs/bullmq";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  UploadedFiles,
  UseInterceptors,
} from "@nestjs/common";
import { FileFieldsInterceptor } from "@nestjs/platform-express";
import { upgradeReport } from "@api-dominoo/core";
import type { Queue } from "bullmq";
import { PrismaService } from "./prisma.service.js";
import { settings } from "./settings.js";
import { assertSafeSpec } from "./spec-safety.js";

interface UploadedSpec {
  originalname: string;
  buffer: Buffer;
}
type Uploads = { base?: UploadedSpec[]; head?: UploadedSpec[] };

@Controller()
export class AnalysesController {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(settings.queue) private readonly queue: Queue,
  ) {}

  /** multipart/form-data: files `base` and `head`, optional field `runTests` ("false" to skip tests). */
  @Post("projects/:id/analyses")
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: "base", maxCount: 1 },
        { name: "head", maxCount: 1 },
      ],
      { limits: { fileSize: 5 * 1024 * 1024 } },
    ),
  )
  async create(@Param("id") projectId: string, @UploadedFiles() files: Uploads, @Body() body: { runTests?: string }) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) throw new NotFoundException(`Project ${projectId} not found.`);
    const base = files?.base?.[0];
    const head = files?.head?.[0];
    if (!base || !head) throw new BadRequestException("Upload two spec files as multipart fields base and head.");
    const baseSpec = base.buffer.toString("utf8");
    const headSpec = head.buffer.toString("utf8");
    try {
      assertSafeSpec(baseSpec, "base spec");
      assertSafeSpec(headSpec, "head spec");
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    const analysis = await this.prisma.analysis.create({
      data: {
        projectId,
        baseSpec,
        headSpec,
        baseName: base.originalname || "base.yaml",
        headName: head.originalname || "head.yaml",
        runTests: body?.runTests !== "false",
      },
      select: { id: true, status: true, createdAt: true },
    });
    await this.queue.add("analyze", { analysisId: analysis.id }, { removeOnComplete: 100, removeOnFail: 100 });
    return analysis;
  }

  @Get("analyses/:id")
  async get(@Param("id") id: string) {
    const analysis = await this.prisma.analysis.findUnique({ where: { id }, omit: { baseSpec: true, headSpec: true } });
    if (!analysis) throw new NotFoundException(`Analysis ${id} not found.`);
    // Reports stored by older versions are upgraded on read (no DB migration).
    return { ...analysis, report: analysis.report ? upgradeReport(analysis.report) : null };
  }
}
