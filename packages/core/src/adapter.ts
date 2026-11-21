import { Ajv } from "ajv";
import type { Change, Graph, Usage } from "./model.js";
import { exec } from "./exec.js";
import { graphSchema, usageSchema, changeSchema } from "./schema.js";

export const ADAPTER_PROTOCOL_VERSION = 1 as const;

/** What an adapter receives (stdin JSON for external adapters). See docs/ADAPTER-PROTOCOL.md. */
export interface AdapterInput {
  protocolVersion: typeof ADAPTER_PROTOCOL_VERSION;
  consumer: { name: string; root: string; options: Record<string, unknown> };
  specs: { base: string; head: string };
  changes: Change[];
}

/** What an adapter returns (stdout JSON for external adapters). */
export interface AdapterOutput {
  usages: Usage[];
  graph: Graph;
  diagnostics: string[];
}

/** Consumer analysis for one stack. Built-in adapters run in-process; external ones via `externalAdapter`. */
export interface Adapter {
  name: string;
  analyze(input: AdapterInput): Promise<AdapterOutput>;
}

const ajv = new Ajv({ allErrors: true, strict: false });

const adapterInputSchema = {
  type: "object",
  required: ["protocolVersion", "consumer", "specs", "changes"],
  properties: {
    protocolVersion: { const: ADAPTER_PROTOCOL_VERSION },
    consumer: {
      type: "object",
      required: ["name", "root", "options"],
      properties: { name: { type: "string" }, root: { type: "string" }, options: { type: "object" } },
    },
    specs: {
      type: "object",
      required: ["base", "head"],
      properties: { base: { type: "string" }, head: { type: "string" } },
    },
    changes: { type: "array", items: changeSchema },
  },
} as const;

const adapterOutputSchema = {
  type: "object",
  required: ["usages", "graph", "diagnostics"],
  properties: {
    usages: { type: "array", items: usageSchema },
    graph: graphSchema,
    diagnostics: { type: "array", items: { type: "string" } },
  },
} as const;

const validateInput = ajv.compile(adapterInputSchema);
const validateOutput = ajv.compile(adapterOutputSchema);

function fail(what: string, errors: unknown): never {
  throw new Error(`Invalid adapter ${what}: ${ajv.errorsText(errors as Parameters<typeof ajv.errorsText>[0])}`);
}

export function parseAdapterInput(json: unknown): AdapterInput {
  if (!validateInput(json)) fail("input", validateInput.errors);
  return json as AdapterInput;
}

export function parseAdapterOutput(json: unknown): AdapterOutput {
  if (!validateOutput(json)) fail("output", validateOutput.errors);
  return json as AdapterOutput;
}

/**
 * An adapter that runs as a child process speaking the stdin/stdout JSON protocol.
 * `command` is argv (no shell), e.g. ["node", "my-adapter.mjs"].
 */
export function externalAdapter(name: string, command: string[], cwd?: string): Adapter {
  const [program, ...args] = command;
  if (!program) throw new Error(`External adapter "${name}" has an empty command.`);
  return {
    name,
    async analyze(input) {
      const bin = program === "node" ? process.execPath : program;
      const result = await exec(bin, args, { cwd: cwd ?? input.consumer.root, input: JSON.stringify(input) });
      if (result.code !== 0) {
        throw new Error(
          `Adapter "${name}" exited with code ${result.code}: ${result.stderr.trim().slice(0, 2000) || "(no stderr)"}`,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.stdout);
      } catch {
        throw new Error(`Adapter "${name}" did not print JSON on stdout: ${result.stdout.slice(0, 300)}`);
      }
      return parseAdapterOutput(parsed);
    },
  };
}

/** Serves a built-in adapter over the stdio protocol (used by `api-domino adapter <name>`). */
export async function serveAdapterOverStdio(
  adapter: Adapter,
  stdin: NodeJS.ReadableStream = process.stdin,
  write: (text: string) => void = (t) => process.stdout.write(t),
): Promise<void> {
  let text = "";
  for await (const chunk of stdin) text += typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
  const input = parseAdapterInput(JSON.parse(text));
  const output = await adapter.analyze(input);
  write(`${JSON.stringify(parseAdapterOutput(output))}\n`);
}
