import { enPart1 } from "./en-part1";
import { enPart2 } from "./en-part2";
import { enPart3 } from "./en-part3";
import { enBackend1 } from "./en-backend1";
import { enBackend2 } from "./en-backend2";
import { enExtra } from "./en-extra";

export const enDict: Record<string, string> = {
  ...enPart1,
  ...enPart2,
  ...enPart3,
  ...enBackend1,
  ...enBackend2,
  ...enExtra,
};
