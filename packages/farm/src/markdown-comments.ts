/** The parts of micromark's tokenizer API that a syntax extension for comments needs. */
type Code = number | null;
type State = (code: Code) => State | undefined;
interface Effects {
  enter(type: string): void;
  exit(type: string): void;
  consume(code: Code): void;
  check(construct: Construct, ok: State, nok: State): State;
}
interface Construct {
  tokenize(this: TokenizeContext, effects: Effects, ok: State, nok: State): State;
  partial?: boolean;
}
interface Extension {
  flow?: Record<number, Construct | Construct[]>;
  text?: Record<number, Construct | Construct[]>;
}
interface TokenizeContext {
  now(): { line: number };
  parser: { lazy: Record<number, boolean> };
}

const LESS_THAN = 60;
const OPENING = [LESS_THAN, 33, 45, 45];
const CLOSING = [45, 45, 62];
/** Micromark's own codes below -2 are line endings, and -2 and -1 are the parts of a tab. */
const isLineEnding = (code: Code) => code !== null && code < -2;
const isSpace = (code: Code) => code === -2 || code === -1 || code === 32;

/** `<!--`, up to and including the next `-->`. A block (`flow`) also has the rest of its line. */
const createTokenizer = (flow: boolean) =>
  function tokenizeComment(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
    let matched = 0;
    let hasData = false;
    const consume = (code: Code) => {
      if (!hasData) effects.enter("htmlCommentData");
      hasData = true;
      effects.consume(code);
    };
    const endData = () => {
      if (hasData) effects.exit("htmlCommentData");
      hasData = false;
    };

    const open: State = (code) => {
      if (code !== OPENING[matched]) return nok(code);
      if (matched === 0) effects.enter("htmlComment");
      consume(code);
      if (++matched < OPENING.length) return open;
      matched = 0;
      return content;
    };
    const content: State = (code) => {
      // An unclosed comment stays the MDX error that it is.
      if (code === null) return nok(code);
      if (isLineEnding(code)) {
        matched = 0;
        endData();
        effects.enter("lineEnding");
        effects.consume(code);
        effects.exit("lineEnding");
        return nextLine;
      }
      // Any number of dashes can stand before `>`.
      if (code === CLOSING[matched]) matched++;
      else if (code !== 45) matched = 0;
      consume(code);
      return matched === CLOSING.length ? close : content;
    };
    // A block ends with the quote or list item that it started in.
    const nextLine: State = (code) =>
      flow && this.parser.lazy[this.now().line] ? nok(code) : content(code);
    const close: State = (code) => {
      if (flow && isSpace(code)) {
        consume(code);
        return close;
      }
      // Before other text, the comment is a part of that text.
      if (flow && code !== null && !isLineEnding(code)) return nok(code);
      endData();
      effects.exit("htmlComment");
      return ok(code);
    };
    return open;
  };

/** Looks ahead: does the rest of the line open a comment? */
const commentAhead: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    let matched = 0;
    effects.enter("htmlCommentData");
    const search: State = (code) => {
      if (code === null || isLineEnding(code)) return nok(code);
      if (code === OPENING[matched]) matched++;
      else matched = code === LESS_THAN ? 1 : 0;
      effects.consume(code);
      if (matched < OPENING.length) return search;
      effects.exit("htmlCommentData");
      return ok;
    };
    return search;
  },
};

/**
 * MDX reads a line that starts with a tag as a block of tags, and fails at anything else after `<`.
 * With a comment on the line it reads the line as text instead, where a comment can stand anywhere.
 */
const leaveCommentsToText = (jsx: Construct): Construct => ({
  ...jsx,
  tokenize(effects, ok, nok) {
    return effects.check(commentAhead, nok, jsx.tokenize.call(this, effects, ok, nok));
  },
});

/** A remark plugin: MDX has no HTML comments, and a Markdown file may have them. Nothing renders. */
export function remarkHtmlComments(this: unknown): void {
  const data = (this as { data(): { micromarkExtensions?: Extension[] } }).data();
  const extensions = (data.micromarkExtensions ??= []);
  for (const { flow } of extensions) {
    if (flow?.[LESS_THAN]) flow[LESS_THAN] = [flow[LESS_THAN]].flat().map(leaveCommentsToText);
  }
  const construct = { name: "htmlComment" };
  extensions.push({
    // `concrete`: a block can have blank lines, and lines that look like other Markdown.
    flow: { [LESS_THAN]: { ...construct, tokenize: createTokenizer(true), concrete: true } },
    text: { [LESS_THAN]: { ...construct, tokenize: createTokenizer(false) } },
  } as Extension);
}
