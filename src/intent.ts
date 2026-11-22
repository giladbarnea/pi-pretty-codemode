export const INTENT_GUIDELINE = "Start every codemode script with a // intent: ... comment (after //@options:, if present). State the overall purpose in ~10 words.";

const INTENT_LINE = /^(?:[ \t]*\/\/ @options:[^\r\n]*\r?\n)?[ \t]*\/\/ intent:[ \t]*([^\r\n]+)(?:\r?\n|$)/;

/** Extract the opening intent once its streamed comment is complete.
 * @example intentFromCode('// intent: Inspect settings\ntext(1);', false) === 'Inspect settings'
 */
export function intentFromCode(code: string, complete: boolean): string | undefined {
  const match = INTENT_LINE.exec(code);
  if (!match || (!complete && !match[0].endsWith("\n"))) return undefined;
  return match[1].trim() || undefined;
}
