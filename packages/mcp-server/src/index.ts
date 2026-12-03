import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  analyze,
  compileCheckAdapter,
  formatReport,
  redact,
  resolveConfig,
  selectRelatedTests,
  type Adapter,
} from "@api-dominoo/core";
import { typescriptVueAdapter } from "@api-dominoo/adapter-typescript-vue";

export const SERVER_VERSION = "0.1.0";

const adapters: Record<string, Adapter> = {
  "typescript-vue": typescriptVueAdapter,
  "compile-check": compileCheckAdapter,
};

export interface ServerOptions {
  /** Directory used to find api-domino.config.yaml and resolve relative paths. */
  cwd?: string;
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

/** Everything the server returns goes through redact(): no credential reaches the MCP client. */
function safe(result: ToolResult): ToolResult {
  return { ...result, content: result.content.map((c) => ({ ...c, text: redact(c.text) })) };
}

function toolError(err: unknown): ToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: `API Domino failed: ${(err as Error).message}\nRun \`api-domino doctor\` in the project to check oasdiff, Node, the config and the consumers.`,
      },
    ],
  };
}

/** Creates the MCP server. Transport-agnostic, so tests can use an in-memory transport. */
export function createServer(options: ServerOptions = {}): McpServer {
  const cwd = () => options.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const server = new McpServer({ name: "api-domino", version: SERVER_VERSION });

  server.registerTool(
    "analyze_api_change",
    {
      title: "Analyze an API change",
      description:
        "Detects breaking changes between two OpenAPI specs, finds the consumer code that breaks (fallen = proven by the " +
        "compiler or tests, wobbling = heuristic), runs related tests and returns a verdict (safe | review-required | blocked). " +
        "Specs are file paths or git:<ref>:<path>; defaults come from api-domino.config.yaml. Call this before finishing any " +
        "change to an API spec, controller or DTO.",
      inputSchema: {
        base: z.string().optional().describe("Base spec: file path or git:<ref>:<path>. Default: spec.base from the config."),
        head: z.string().optional().describe("Head spec: file path or git:<ref>:<path>. Default: spec.head from the config."),
        configPath: z.string().optional().describe("Path to api-domino.config.yaml. Default: nearest one above the project dir."),
        runTests: z.boolean().optional().describe("Run related tests (default true). False is faster."),
      },
    },
    async ({ base, head, configPath, runTests }): Promise<ToolResult> => {
      try {
        const config = resolveConfig(cwd(), configPath);
        const { report, diagnostics } = await analyze({ config, base, head, cwd: cwd(), adapters, runTests: runTests ?? true });
        return safe({
          content: [
            { type: "text", text: formatReport(report, "agent", diagnostics) },
            { type: "text", text: formatReport(report, "json") },
          ],
        });
      } catch (err) {
        return safe(toolError(err));
      }
    },
  );

  server.registerTool(
    "get_related_tests",
    {
      title: "Get related tests",
      description:
        "Lists the test files related to the given source files (via the consumer's Vitest), without running them.",
      inputSchema: {
        files: z.array(z.string()).min(1).describe("Source files, relative to the consumer root."),
        configPath: z.string().optional().describe("Path to api-domino.config.yaml."),
        consumer: z.string().optional().describe("Consumer name from the config (default: all consumers)."),
      },
    },
    async ({ files, configPath, consumer }): Promise<ToolResult> => {
      try {
        const config = resolveConfig(cwd(), configPath);
        const tests = await selectRelatedTests(config, files, consumer);
        return safe({
          content: [
            {
              type: "text",
              text: tests.length ? `Related tests (${tests.length}):\n${tests.map((t) => `- ${t}`).join("\n")}` : "No related tests.",
            },
            { type: "text", text: JSON.stringify({ tests }) },
          ],
        });
      } catch (err) {
        return safe(toolError(err));
      }
    },
  );
  return server;
}
