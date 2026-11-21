import { Node, SyntaxKind, type CallExpression, type Expression } from "ts-morph";

/** A URL as written in code: literal text and dynamic parts (`${id}`, `+ id`, variables). */
export type UrlPart = { lit: string } | { dyn: true };

const DYN = "\u0001";

/** Builds the URL shape of an expression, or undefined if it can't be a URL string. */
export function urlShape(expr: Expression | Node): UrlPart[] | undefined {
  if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) {
    return [{ lit: expr.getLiteralValue() }];
  }
  if (Node.isTemplateExpression(expr)) {
    const parts: UrlPart[] = [{ lit: expr.getHead().getLiteralText() }];
    for (const span of expr.getTemplateSpans()) {
      parts.push({ dyn: true }, { lit: span.getLiteral().getLiteralText() });
    }
    return parts;
  }
  if (Node.isBinaryExpression(expr) && expr.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    const left = urlShape(expr.getLeft()) ?? [{ dyn: true }];
    const right = urlShape(expr.getRight()) ?? [{ dyn: true }];
    return [...left, ...right];
  }
  if (Node.isParenthesizedExpression(expr)) return urlShape(expr.getExpression());
  return undefined;
}

/** Flattens a shape into a string with DYN placeholders, without origin/query, or undefined if not a path. */
export function shapeToPath(shape: UrlPart[]): { path: string; anyPrefix: boolean } | undefined {
  let s = shape.map((p) => ("lit" in p ? p.lit : DYN)).join("");
  if (!shape.some((p) => "lit" in p && p.lit.includes("/"))) return undefined;
  let anyPrefix = false;
  const origin = /^https?:\/\/[^/]+/.exec(s);
  if (origin) s = s.slice(origin[0].length);
  else if (s.startsWith(DYN)) {
    // `${baseUrl}/products/${id}`: the leading dynamic part is a base URL.
    anyPrefix = true;
    s = s.replace(/^\u0001+/, "");
  }
  s = s.split(/[?#]/)[0]!;
  if (!s.startsWith("/")) return undefined;
  if (s.length > 1) s = s.replace(/\/$/, "");
  return { path: s, anyPrefix };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when a URL shape from code can address an OpenAPI path:
 * "/products/{id}" (openapi-fetch), "/products/" + id, `/products/${id}`, "/products/42".
 */
export function shapeMatchesPath(shape: UrlPart[], specPath: string): boolean {
  const flat = shapeToPath(shape);
  if (!flat) return false;
  const prefix = flat.anyPrefix ? "^(?:.*)?" : "^";
  // Code shape as a pattern (dynamic parts match within one segment), tested against the spec path text.
  const codePattern = new RegExp(`${prefix}${flat.path.split(DYN).map(escapeRegExp).join("[^/]*")}$`);
  if (codePattern.test(specPath)) return true;
  // Spec path as a pattern ({param} matches one segment), tested against concrete code text.
  const specPattern = new RegExp(`${prefix}${escapeRegExp(specPath).replace(/\\\{[^}]+\\\}/g, "[^/]+")}$`);
  return specPattern.test(flat.path.split(DYN).join("x"));
}

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const FETCH_LIKE = new Set(["fetch", "$fetch", "ofetch", "useFetch", "ky"]);

/** An HTTP call found in code. `method` is undefined when it can't be determined statically. */
export interface HttpCall {
  call: CallExpression;
  method?: string;
  shape: UrlPart[];
}

/**
 * Recognises HTTP calls: `x.get(url)` / `x.GET(url)` (axios, openapi-fetch, ky, ...) and
 * `fetch(url, { method })`-style functions. Returns undefined for anything else.
 */
export function asHttpCall(call: CallExpression): HttpCall | undefined {
  const [first, second] = call.getArguments();
  if (!first) return undefined;
  const callee = call.getExpression();
  let method: string | undefined;
  if (Node.isPropertyAccessExpression(callee)) {
    const name = callee.getName();
    if (!METHODS.includes(name.toLowerCase())) return undefined;
    method = name.toUpperCase();
  } else if (Node.isIdentifier(callee) && FETCH_LIKE.has(callee.getText())) {
    method = "GET";
    if (second && Node.isObjectLiteralExpression(second)) {
      const prop = second.getProperty("method");
      if (prop && Node.isPropertyAssignment(prop)) {
        const init = prop.getInitializer();
        method = init && (Node.isStringLiteral(init) || Node.isNoSubstitutionTemplateLiteral(init))
          ? init.getLiteralValue().toUpperCase()
          : undefined;
      }
    }
  } else {
    return undefined;
  }
  const shape = urlShape(first);
  if (!shape || !shapeToPath(shape)) return undefined;
  return { call, method, shape };
}
