import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post } from "@nestjs/common";
import { projectConfig } from "./analysis-runner.js";
import { PrismaService } from "./prisma.service.js";

interface CreateProjectBody {
  name?: unknown;
  rootPath?: unknown;
  config?: unknown;
}

@Controller("projects")
export class ProjectsController {
  constructor(private readonly prisma: PrismaService) {}

  /** JSON body: { name, rootPath (absolute, on the API server), config? (api-domino.config.yaml text) }. */
  @Post()
  async create(@Body() body: CreateProjectBody) {
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const rootPath = typeof body?.rootPath === "string" ? body.rootPath.trim() : "";
    const config = typeof body?.config === "string" && body.config.trim() ? body.config : null;
    if (!name) throw new BadRequestException("name is required.");
    if (!rootPath || !isAbsolute(rootPath)) {
      throw new BadRequestException("rootPath must be an absolute path on the API server.");
    }
    if (!existsSync(rootPath) || !statSync(rootPath).isDirectory()) {
      throw new BadRequestException(`rootPath does not exist: ${rootPath}`);
    }
    try {
      projectConfig(rootPath, config);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    return this.prisma.project.create({ data: { name, rootPath, config } });
  }

  @Get()
  list() {
    return this.prisma.project.findMany({ orderBy: { createdAt: "desc" } });
  }

  @Get(":id")
  async get(@Param("id") id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: {
        analyses: {
          orderBy: { createdAt: "desc" },
          take: 20,
          select: { id: true, status: true, baseName: true, headName: true, createdAt: true, finishedAt: true, error: true },
        },
      },
    });
    if (!project) throw new NotFoundException(`Project ${id} not found.`);
    return project;
  }
}
