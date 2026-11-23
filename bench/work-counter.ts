// Counts the shared Bash highlighter's native work at its WASM boundary: tree-sitter parses and queries.
import { Parser, Query } from "web-tree-sitter";

type Work = { parses: number; queries: number };
const work: Work = { parses: 0, queries: 0 };

/** Reset the counters and return the work done since the previous reset. */
export function takeWork(): Work {
  const taken = { ...work };
  Object.assign(work, { parses: 0, queries: 0 });
  return taken;
}

function counted<Arguments extends unknown[], Returned>(counter: keyof Work, call: (...args: Arguments) => Returned): (...args: Arguments) => Returned {
  return function (this: unknown, ...args: Arguments): Returned {
    work[counter]++;
    return call.apply(this, args);
  };
}

Parser.prototype.parse = counted("parses", Parser.prototype.parse);
Query.prototype.captures = counted("queries", Query.prototype.captures);
