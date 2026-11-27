// Counts native and highlighting work at their library boundaries: the shared Bash highlighter's tree-sitter parses
// and queries, and Pi's highlight.js passes over JavaScript.
import hljs from "highlight.js/lib/core.js";
import { Parser, Query } from "web-tree-sitter";

type Work = { parses: number; queries: number; javascriptHighlights: number };
const work: Work = { parses: 0, queries: 0, javascriptHighlights: 0 };

/** Reset the counters and return the work done since the previous reset. */
export function takeWork(): Work {
  const taken = { ...work };
  Object.assign(work, { parses: 0, queries: 0, javascriptHighlights: 0 });
  return taken;
}

function counted<Arguments extends unknown[], Returned>(count: (...args: Arguments) => void, call: (...args: Arguments) => Returned): (...args: Arguments) => Returned {
  return function (this: unknown, ...args: Arguments): Returned {
    count(...args);
    return call.apply(this, args);
  };
}

Parser.prototype.parse = counted(() => { work.parses++; }, Parser.prototype.parse);
Query.prototype.captures = counted(() => { work.queries++; }, Query.prototype.captures);
hljs.highlight = counted((_code: string, options: { language: string }) => {
  if (options.language === "javascript") work.javascriptHighlights++;
}, hljs.highlight as (code: string, options: { language: string }) => ReturnType<typeof hljs.highlight>) as typeof hljs.highlight;
