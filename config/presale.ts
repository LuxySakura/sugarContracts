// America/New_York calendar dates; endTime is the exclusive next midnight.
// Explicit UTC offsets account for daylight saving time (including its November end).
const timestamp = (date: string) => BigInt(Date.parse(date) / 1000);

export const PRESALE_ROUNDS = [
  {price: 80_000_000_000_000_000n, startTime: timestamp("2026-01-22T00:00:00-05:00"), endTime: timestamp("2026-02-19T00:00:00-05:00")},
  {price: 160_000_000_000_000_000n, startTime: timestamp("2026-02-19T00:00:00-05:00"), endTime: timestamp("2026-03-20T00:00:00-04:00")},
  {price: 360_000_000_000_000_000n, startTime: timestamp("2026-03-20T00:00:00-04:00"), endTime: timestamp("2026-05-08T00:00:00-04:00")},
  {price: 720_000_000_000_000_000n, startTime: timestamp("2026-05-08T00:00:00-04:00"), endTime: timestamp("2026-06-21T00:00:00-04:00")},
  {price: 750_000_000_000_000_000n, startTime: timestamp("2026-06-21T00:00:00-04:00"), endTime: timestamp("2027-01-23T00:00:00-05:00")},
] as const;

export const PRESALE_VESTING = {
  tgeTimestamp: PRESALE_ROUNDS[4].endTime,
  // Six calendar months after TGE, followed by 24 calendar months of linear vesting.
  cliffEndTimestamp: timestamp("2027-07-23T00:00:00-04:00"),
  vestingEndTimestamp: timestamp("2029-07-23T00:00:00-04:00"),
} as const;
