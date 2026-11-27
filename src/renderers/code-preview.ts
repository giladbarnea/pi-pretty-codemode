import { readFileSync } from "node:fs";
import { createFromBuffer, type Formatter } from "@dprint/formatter";
import { getBuffer as bashPlugin } from "@dprint/shfmt";
import { getPath as javascriptPluginPath } from "@dprint/typescript";
import { canFormatPreview } from "./preview.ts";

/** Lazily create one formatter for each language, and decline invalid or oversized source.
 * @example codePreview("preview.js", loadJavascript)("const =") === "const ="
 */
function codePreview(filePath: string, load: () => Formatter): (source: string) => string {
  let formatter: Formatter | undefined;
  return source => {
    if (!canFormatPreview(source)) return source;
    formatter ??= load();
    try { return formatter.formatText({ filePath, fileText: source }); }
    catch { return source; }
  };
}

export const javascriptPreview = codePreview("preview.js", () => {
  const formatter = createFromBuffer(readFileSync(javascriptPluginPath()));
  formatter.setConfig({ indentWidth: 2, lineWidth: 76 }, { quoteStyle: "preferDouble", quoteProps: "preserve" });
  return formatter;
});

export const bashPreview = codePreview("preview.bash", () => {
  const formatter = createFromBuffer(bashPlugin());
  formatter.setConfig({}, { dialect: "bash", useTabs: false, indentWidth: 2, binaryNextLine: true, switchCaseIndent: true, spaceRedirects: true });
  return formatter;
});
