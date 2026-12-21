import {PRESALE_ROUNDS} from "./presale.js";

export const SWEET_ROUND_CAP = 50_000_000n * 10n ** 18n;

// Only the first four historical windows are dated. Both zeroes on round five
// denote administrator control. TGE is the block of confirmTge(), never a sale window.
export const SWEET_PRESALE_ROUNDS = [
  PRESALE_ROUNDS[0], PRESALE_ROUNDS[1], PRESALE_ROUNDS[2], PRESALE_ROUNDS[3],
  {price: PRESALE_ROUNDS[4].price, startTime: 0n, endTime: 0n},
] as const;
