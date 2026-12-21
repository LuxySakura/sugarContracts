import {getAddress, zeroAddress, type Address} from "viem";
import type {WalletPoints} from "./quarterlySettlement.js";

export interface BenefitSample {
  timestamp: bigint;
  direct: bigint;
  directEligible: boolean;
  allocated: bigint;
  claimed: bigint;
  receipt: bigint;
  positions: readonly {id: bigint; beneficiary: Address; amount: bigint; withdrawn: boolean}[];
}

type PresaleBalance = Pick<BenefitSample, "allocated" | "claimed" | "receipt">;
export type WebBenefitSample = BenefitSample & {rolling?: PresaleBalance};

// Inputs must come from the same finalized block per slot, for the named
// beneficiary, the formal token, its receipt vault and one official pool.
// Match the test app's four slots and separate daily minima; block selection,
// identifying all positions and approving direct eligibility remain upstream.
export function beneficiaryPoints(beneficiary: Address, excluded: readonly Address[],
  starts: bigint, ends: bigint, samples: readonly BenefitSample[]): WalletPoints {
  const day = 86400n, slot = day / 4n;
  if (starts < 0n || starts % day || ends % day || ends <= starts || BigInt(samples.length) * slot !== ends - starts) {
    throw new Error("Incomplete UTC period");
  }
  return sumMinima(beneficiary, excluded, starts, slot, samples);
}

// WebDistributor compresses one test day to a period of four one-minute slots.
export function webRehearsalPoints(beneficiary: Address, excluded: readonly Address[],
  starts: bigint, samples: readonly WebBenefitSample[]): WalletPoints {
  if (starts <= 0n || samples.length !== 4) throw new Error("Incomplete web period");
  // A missing slot must not be mistaken for a zero balance before the first purchase.
  const rolling = samples.some(s => s.rolling !== undefined) ? samples.map(s => {
    if (!s.rolling) throw new Error("Incomplete rolling presale samples");
    return unclaimed(s.rolling);
  }) : undefined;
  return sumMinima(beneficiary, excluded, starts, 60n, samples, rolling);
}

function unclaimed({allocated, claimed, receipt}: PresaleBalance) {
  if (claimed < 0n || receipt < 0n || allocated - claimed !== receipt) {
    throw new Error("Inconsistent receipt or balance");
  }
  // The receipt corroborates the allocation. Never add both.
  return allocated - claimed;
}

function sumMinima(beneficiary: Address, excluded: readonly Address[], starts: bigint, slot: bigint,
  samples: readonly BenefitSample[], rolling?: readonly bigint[]): WalletPoints {
  const wallet = getAddress(beneficiary);
  if (wallet === zeroAddress || excluded.some(address => getAddress(address) === wallet)) {
    throw new Error("Excluded beneficiary");
  }
  let basePoints = 0n, rewardPoints = 0n, base = 0n, reward = 0n;
  for (const [i, s] of samples.entries()) {
    const from = starts + BigInt(i) * slot;
    if (s.timestamp < from || s.timestamp >= from + slot) throw new Error("Missing or repeated sample slot");
    if (s.direct < 0n) throw new Error("Inconsistent receipt or balance");
    let eligible = unclaimed(s) + (rolling?.[i] ?? 0n);
    const seen = new Set<bigint>();
    for (const p of s.positions) {
      if (p.id <= 0n || seen.has(p.id) || getAddress(p.beneficiary) !== wallet || p.amount <= 0n) {
        throw new Error("Invalid or duplicate position");
      }
      seen.add(p.id);
      if (!p.withdrawn) eligible += p.amount;
    }
    const total = eligible + (s.directEligible ? s.direct : 0n);
    if (i % 4 === 0 || total < base) base = total;
    if (i % 4 === 0 || eligible < reward) reward = eligible;
    if (i % 4 === 3) {
      basePoints += base;
      rewardPoints += reward;
    }
  }
  return {beneficiary: wallet, basePoints, rewardPoints};
}
