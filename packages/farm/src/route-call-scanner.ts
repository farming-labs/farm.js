/**
 * Tokenizer-aware extractor for programmatic route path literals.
 *
 * `page("/…")` / `createRoute("/…")` declarations are discovered by scanning raw source
 * files. A naive regex over the raw source matches the same call shape inside comments,
 * string literals, regex literals, and member-access calls (e.g. `pager.page("/x")`),
 * which can feed non-call text through `normalizeProgrammaticRoutePath` (crashing the
 * type-generation step) or silently widen the generated route unions with phantom paths.
 *
 * This module walks the source with a tiny lexer that classifies every code region
 * (skipping comments, string literals, template literals, and regex literals) and only
 * collects string-literal first arguments of real `page(…)` / `createRoute(…)` call
 * expressions. The previous significant token is tracked so member-access calls are
 * excluded and `/` is disambiguated as a regex literal versus a division operator.
 *
 * Static template-literal arguments (`` page(`/products/list`, …) `` with no `${…}`)
 * are preserved; dynamic templates are excluded.
 */

type PrevKind =
  | "none"
  | "identifier"
  | "keyword"
  | "value" // string, template, regex, number, or value keyword
  | "dot" // `.` member access
  | "questionDot" // `?.` optional member access
  | "spread" // `...`
  | "open" // `(`, `[`, `{`
  | "close" // `)`, `]`, `}`
  | "operator"; // anything else that may begin an expression

// Keywords that are followed by an expression (regex literals may follow).
const EXPRESSION_KEYWORDS = new Set([
  "return",
  "typeof",
  "delete",
  "void",
  "new",
  "throw",
  "instanceof",
  "in",
  "of",
  "await",
  "yield",
  "else",
  "do",
  "case",
]);
// Identifier-like keywords that denote a value (division follows).
const VALUE_KEYWORDS = new Set(["true", "false", "null", "this", "super", "undefined"]);
const CONTROL_PAREN_KEYWORDS = new Set(["if", "for", "while", "switch", "with", "catch"]);
const REGEX_CONTEXT: ReadonlySet<PrevKind> = new Set([
  "none",
  "open",
  "operator",
  "keyword",
  "spread",
]);

function isWhitespace(char: string): boolean {
  return (
    char === " " ||
    char === "\t" ||
    char === "\n" ||
    char === "\r" ||
    char === "\f" ||
    char === "\v"
  );
}

function isIdentifierStart(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isIdentifierPart(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  );
}

function isDigit(char: string): boolean {
  const code = char.charCodeAt(0);
  return code >= 48 && code <= 57;
}

export function extractProgrammaticPageCallPathLiterals(source: string): string[] {
  if (!source.includes("page") && !source.includes("createRoute")) {
    return [];
  }

  const results = new Set<string>();
  const length = source.length;
  let cursor = 0;
  const controlParentheses: boolean[] = [];
  let nextParenthesisIsControl = false;
  let prev: PrevKind = "none";

  function readIdentifier(start: number): { end: number; text: string } {
    let end = start;
    while (end < length && isIdentifierPart(source[end])) end++;
    return { end, text: source.slice(start, end) };
  }

  function readStringLiteral(
    start: number,
    quote: string,
  ): { end: number; content: string } | null {
    let end = start + 1;
    while (end < length) {
      const char = source[end];
      if (char === "\\") {
        end += 2;
        continue;
      }
      if (char === quote) {
        return { end: end + 1, content: source.slice(start + 1, end) };
      }
      end++;
    }
    return null;
  }

  function readTemplateLiteral(start: number): {
    end: number;
    content: string;
    dynamic: boolean;
  } | null {
    let end = start + 1;
    let dynamic = false;
    while (end < length) {
      const char = source[end];
      if (char === "\\") {
        end += 2;
        continue;
      }
      if (char === "`") {
        return { end: end + 1, content: source.slice(start + 1, end), dynamic };
      }
      if (char === "$" && source[end + 1] === "{") {
        dynamic = true;
        const after = skipTemplateInterpolation(end + 2);
        if (after === -1) return null;
        end = after;
        continue;
      }
      end++;
    }
    return null;
  }

  function skipTemplateInterpolation(start: number): number {
    let end = start;
    let depth = 1;
    while (end < length && depth > 0) {
      const char = source[end];
      if (char === "\\") {
        end += 2;
        continue;
      }
      if (char === "{") {
        depth++;
        end++;
        continue;
      }
      if (char === "}") {
        depth--;
        end++;
        continue;
      }
      if (char === '"' || char === "'") {
        const result = readStringLiteral(end, char);
        if (!result) return -1;
        end = result.end;
        continue;
      }
      if (char === "`") {
        const result = readTemplateLiteral(end);
        if (!result) return -1;
        end = result.end;
        continue;
      }
      end++;
    }
    return depth === 0 ? end : -1;
  }

  function readRegexLiteral(start: number): number | null {
    let end = start + 1;
    let inClass = false;
    while (end < length) {
      const char = source[end];
      if (char === "\\") {
        end += 2;
        continue;
      }
      if (char === "[") {
        inClass = true;
        end++;
        continue;
      }
      if (char === "]") {
        inClass = false;
        end++;
        continue;
      }
      if (char === "/" && !inClass) {
        end++;
        while (end < length && source[end] >= "a" && source[end] <= "z") end++;
        return end;
      }
      if (char === "\n") return null;
      end++;
    }
    return null;
  }

  function skipLineComment(start: number): number {
    let end = start + 2;
    while (end < length && source[end] !== "\n") end++;
    return end;
  }

  function skipBlockComment(start: number): number {
    let end = start + 2;
    while (end < length) {
      if (source[end] === "*" && source[end + 1] === "/") return end + 2;
      end++;
    }
    return end;
  }

  function readNumber(start: number): number {
    const first = source[start];
    let end = start;
    if (first === "0") {
      const prefix = source[start + 1];
      if (
        prefix === "x" ||
        prefix === "X" ||
        prefix === "o" ||
        prefix === "O" ||
        prefix === "b" ||
        prefix === "B"
      ) {
        end = start + 2;
        while (end < length && /[0-9a-fA-F_]/.test(source[end])) end++;
        if (source[end] === "n") end++;
        return end;
      }
    }
    while (end < length && (isDigit(source[end]) || source[end] === "_")) end++;
    if (source[end] === ".") {
      end++;
      while (end < length && (isDigit(source[end]) || source[end] === "_")) end++;
    }
    if (source[end] === "e" || source[end] === "E") {
      end++;
      if (source[end] === "+" || source[end] === "-") end++;
      while (end < length && (isDigit(source[end]) || source[end] === "_")) end++;
    }
    if (source[end] === "n") end++;
    return end;
  }

  function classifyWord(text: string): PrevKind {
    if (VALUE_KEYWORDS.has(text)) return "value";
    if (EXPRESSION_KEYWORDS.has(text)) return "keyword";
    return "identifier";
  }

  while (cursor < length) {
    const char = source[cursor];

    if (isWhitespace(char)) {
      cursor++;
      continue;
    }

    if (char === "/" && source[cursor + 1] === "/") {
      cursor = skipLineComment(cursor);
      continue;
    }
    if (char === "/" && source[cursor + 1] === "*") {
      cursor = skipBlockComment(cursor);
      continue;
    }

    if (char === '"' || char === "'") {
      const result = readStringLiteral(cursor, char);
      prev = "value";
      nextParenthesisIsControl = false;
      cursor = result ? result.end : length;
      continue;
    }

    if (char === "`") {
      const result = readTemplateLiteral(cursor);
      prev = "value";
      nextParenthesisIsControl = false;
      cursor = result ? result.end : length;
      continue;
    }

    if (char === "/" && REGEX_CONTEXT.has(prev)) {
      const end = readRegexLiteral(cursor);
      if (end !== null) {
        prev = "value";
        nextParenthesisIsControl = false;
        cursor = end;
        continue;
      }
      // Not a regex literal: fall through to operator handling.
    }

    if (isIdentifierStart(char)) {
      const { end: idEnd, text } = readIdentifier(cursor);
      const isMemberAccess = prev === "dot" || prev === "questionDot";

      let next = idEnd;
      while (next < length && isWhitespace(source[next])) next++;

      if (!isMemberAccess && (text === "page" || text === "createRoute") && source[next] === "(") {
        let argStart = next + 1;
        while (argStart < length && isWhitespace(source[argStart])) argStart++;
        const quote = source[argStart];

        if (quote === '"' || quote === "'") {
          const arg = readStringLiteral(argStart, quote);
          if (arg) {
            results.add(arg.content);
            prev = "value";
            nextParenthesisIsControl = false;
            cursor = arg.end;
            continue;
          }
        } else if (quote === "`") {
          const arg = readTemplateLiteral(argStart);
          if (arg) {
            if (!arg.dynamic) results.add(arg.content);
            prev = "value";
            nextParenthesisIsControl = false;
            cursor = arg.end;
            continue;
          }
        }
      }

      prev = classifyWord(text);
      nextParenthesisIsControl = CONTROL_PAREN_KEYWORDS.has(text);
      cursor = idEnd;
      continue;
    }

    if (isDigit(char) || (char === "." && isDigit(source[cursor + 1] || ""))) {
      prev = "value";
      nextParenthesisIsControl = false;
      cursor = readNumber(cursor);
      continue;
    }

    if (char === "?" && source[cursor + 1] === ".") {
      prev = "questionDot";
      nextParenthesisIsControl = false;
      cursor += 2;
      continue;
    }
    if (char === "." && source[cursor + 1] === "." && source[cursor + 2] === ".") {
      prev = "spread";
      nextParenthesisIsControl = false;
      cursor += 3;
      continue;
    }
    if (char === "." && source[cursor + 1] === ".") {
      prev = "operator";
      nextParenthesisIsControl = false;
      cursor += 2;
      continue;
    }
    if (char === ".") {
      prev = "dot";
      nextParenthesisIsControl = false;
      cursor += 1;
      continue;
    }

    if (char === "(") {
      controlParentheses.push(nextParenthesisIsControl);
      nextParenthesisIsControl = false;
      prev = "open";
      cursor++;
      continue;
    }
    if (char === "[" || char === "{") {
      nextParenthesisIsControl = false;
      prev = "open";
      cursor++;
      continue;
    }
    if (char === ")") {
      // A regex literal may begin an expression statement immediately after a
      // control-flow condition (`if (ready) /.../.test(value)`). A plain
      // "close" token would misread that slash as division and then discover
      // phantom page() calls inside the regex body.
      prev = controlParentheses.pop() ? "keyword" : "close";
      nextParenthesisIsControl = false;
      cursor++;
      continue;
    }
    if (char === "]" || char === "}") {
      prev = "close";
      nextParenthesisIsControl = false;
      cursor++;
      continue;
    }

    prev = "operator";
    nextParenthesisIsControl = false;
    cursor++;
  }

  return results.size > 0 ? Array.from(results) : [];
}
