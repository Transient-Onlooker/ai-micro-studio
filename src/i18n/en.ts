import { enPart1 } from "./en-part1";
import { enPart2 } from "./en-part2";
import { enPart3 } from "./en-part3";

export const enDict: Record<string, string> = {
  ...enPart1,
  ...enPart2,
  ...enPart3,
};
