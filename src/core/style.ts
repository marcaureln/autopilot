import { styleText } from "node:util";

// styleText drops the colors when stdout is not a terminal, and follows NO_COLOR and FORCE_COLOR.
export function step(text: string): void {
  console.log(`${styleText(["bold", "blue"], "==>")} ${text}`);
}
