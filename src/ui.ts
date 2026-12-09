/** 终端输出工具：颜色、CJK 宽度对齐、截断。 */

let colorEnabled =
  Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";

export function setColorEnabled(enabled: boolean): void {
  colorEnabled = enabled;
}

export function colorEnabledNow(): boolean {
  return colorEnabled;
}

function wrap(open: number, close: number, text: string): string {
  return colorEnabled ? `\u001b[${open}m${text}\u001b[${close}m` : text;
}

export const red = (text: string): string => wrap(31, 39, text);
export const green = (text: string): string => wrap(32, 39, text);
export const yellow = (text: string): string => wrap(33, 39, text);
export const blue = (text: string): string => wrap(34, 39, text);
export const magenta = (text: string): string => wrap(35, 39, text);
export const cyan = (text: string): string => wrap(36, 39, text);
export const dim = (text: string): string => wrap(2, 22, text);
export const bold = (text: string): string => wrap(1, 22, text);

const ANSI_RE = /\u001b\[[0-9;]*m/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of stripAnsi(text)) {
    const codePoint = char.codePointAt(0) ?? 0;
    width += isWide(codePoint) ? 2 : 1;
  }
  return width;
}

export function padEndDisplay(text: string, width: number): string {
  const current = displayWidth(text);
  return current >= width ? text : text + " ".repeat(width - current);
}

export function truncateDisplay(text: string, width: number): string {
  if (displayWidth(text) <= width) return text;
  let out = "";
  let used = 0;
  for (const char of stripAnsi(text)) {
    const current = isWide(char.codePointAt(0) ?? 0) ? 2 : 1;
    if (used + current > width - 1) break;
    out += char;
    used += current;
  }
  return `${out}…`;
}
