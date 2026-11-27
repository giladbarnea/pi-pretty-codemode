const MAX_PREVIEW_BYTES = 16 * 1024;
const MAX_JSON_DEPTH = 32;
const TEXT_ITEM = /^==> text ([1-9]\d*)\/([1-9]\d*) <==\n/gm;

/** Cache the current display transform, including declined inputs, independently of width and theme.
 * @example memoizedPreview((source) => source.toUpperCase())("hello") === "HELLO"
 */
export function memoizedPreview<Preview>(format: (source: string) => Preview): (source: string) => Preview {
  let cached: { source: string; preview: Preview } | undefined;
  return source => {
    if (cached?.source !== source) cached = { source, preview: format(source) };
    return cached.preview;
  };
}

/** Decline oversized input and source containing terminal controls other than line breaks and tabs.
 * @example canFormatPreview("echo \x1b[2J") === false
 */
export function canFormatPreview(source: string): boolean {
  return Buffer.byteLength(source) <= MAX_PREVIEW_BYTES && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(source);
}

/** Indent original JSON tokens, without round-tripping through JavaScript values.
 * @example indentJson('[9e+2,-0]') === '[\n  9e+2,\n  -0\n]'
 */
function indentJson(source: string): string | undefined {
  if (!/^[ \t\r\n]*[\[{]/.test(source)) return undefined;
  try { JSON.parse(source); } catch { return undefined; }
  const tokens = source.match(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]|[^{}\[\],:" \t\r\n]+/g)!;
  const pieces: string[] = [];
  let depth = 0;
  const newline = (): void => { pieces.push("\n", "  ".repeat(depth)); };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    switch (token) {
      case "{": case "[":
        pieces.push(token);
        if (tokens[index + 1] === (token === "{" ? "}" : "]")) {
          pieces.push(tokens[++index]);
          break;
        }
        if (++depth > MAX_JSON_DEPTH) return undefined;
        newline();
        break;
      case "}": case "]":
        depth--;
        newline();
        pieces.push(token);
        break;
      case ",":
        pieces.push(token);
        newline();
        break;
      case ":":
        pieces.push(": ");
        break;
      default:
        pieces.push(token);
    }
  }
  return pieces.join("");
}

type OutputPart = { text: string; json?: true };

/** Keep complete JSON items as separate syntax-highlighting units inside mixed Script output.
 * @example jsonPreview('[1,2]')?.[0].text === '[\n  1,\n  2\n]'
 */
export function jsonPreview(source: string): OutputPart[] | undefined {
  if (!canFormatPreview(source)) return undefined;
  if (!source.startsWith("==> text ")) {
    const json = indentJson(source);
    return json === undefined ? undefined : [{ text: json, json: true }];
  }
  const markers = Array.from(source.matchAll(TEXT_ITEM));
  if (markers.length < 2 || markers[0].index !== 0 || markers.some((marker, index) =>
    marker[1] !== String(index + 1) || marker[2] !== String(markers.length))) return undefined;
  const parts = markers.flatMap((marker, index): OutputPart[] => {
    const next = markers[index + 1];
    const body = source.slice(marker.index + marker[0].length, next ? next.index - 1 : source.length);
    const json = indentJson(body);
    return [{ text: marker[0].slice(0, -1) }, json === undefined ? { text: body } : { text: json, json: true }];
  });
  return parts.some(part => part.json) ? parts : undefined;
}
