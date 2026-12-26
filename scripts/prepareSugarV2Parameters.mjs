import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {getAddress, parseUnits, formatUnits} from "viem";
import {PRESALE_ROUNDS} from "../config/presale.ts";

const ny = new Intl.DateTimeFormat("en-CA", {timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"});
function dateParts(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Use a New York date in YYYY-MM-DD format");
  const parts = value.split("-").map(Number), date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (date.toISOString().slice(0, 10) !== value) throw new Error(`Invalid calendar date: ${value}`);
  return parts;
}
export function newYorkMidnight(value) {
  const [year, month, day] = dateParts(value), target = Date.UTC(year, month - 1, day);
  let instant = target;
  for (let i = 0; i < 4; i++) {
    const p = Object.fromEntries(ny.formatToParts(new Date(instant)).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
    const delta = target - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (delta === 0) return BigInt(instant / 1000);
    instant += delta;
  }
  throw new Error(`Cannot resolve New York midnight: ${value}`);
}
export function addCalendarMonths(value, months) {
  const [year, month, day] = dateParts(value);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, lastDay))).toISOString().slice(0, 10);
}
function buildParameters(config, moduleName) {
  if (!/^\d+(\.\d{1,18})?$/.test(config.fifthRoundTokens)) throw new Error("Invalid fifthRoundTokens");
  const cap = parseUnits(config.fifthRoundTokens, 18);
  if (cap <= 0n) throw new Error("Fifth-round cap must be positive");
  const start = newYorkMidnight(config.fifthStartNewYork), tge = newYorkMidnight(config.fifthEndNewYork);
  const cliffDate = addCalendarMonths(config.fifthEndNewYork, 6), endDate = addCalendarMonths(cliffDate, 24);
  if (start < PRESALE_ROUNDS[3].endTime || start >= tge) throw new Error("Fifth-round dates overlap history or are reversed");
  const params = {tokenName: config.tokenName ?? "SugarCoin", tokenSymbol: config.tokenSymbol ?? "SUGAR",
    admin: getAddress(config.admin), usdt: getAddress(config.usdt), usdc: getAddress(config.usdc),
    priceFeed: getAddress(config.priceFeed), fifthRoundCap: `${cap}n`,
    maxEthPriceAge: `${BigInt(config.maxEthPriceAge ?? 3600)}n`,
    rounds: PRESALE_ROUNDS.map((round, i) => ({price: `${round.price}n`, startTime: `${i === 4 ? start : round.startTime}n`, endTime: `${i === 4 ? tge : round.endTime}n`})),
  };
  if (moduleName === "SugarV2Module") Object.assign(params, {legacyToken: getAddress(config.legacyToken),
    legacySnapshot: config.legacySnapshot, legacySupplyAtSnapshot: `${BigInt(config.legacySupplyAtSnapshot)}n`,
    tgeTimestamp: `${tge}n`, cliffEndTimestamp: `${newYorkMidnight(cliffDate)}n`, vestingEndTimestamp: `${newYorkMidnight(endDate)}n`});
  else params.vestingAddress = config.vestingAddress ? getAddress(config.vestingAddress) : "0x0000000000000000000000000000000000000000";
  return {parameters: {[moduleName]: params}, summary: {fifthRoundTokens: config.fifthRoundTokens,
    totalSupplyTokens: formatUnits(200_000_000n * 10n ** 18n + cap, 18),
    fifthStartNewYork: config.fifthStartNewYork, fifthEndExclusiveNewYork: config.fifthEndNewYork,
    tgeNewYork: config.fifthEndNewYork, cliffEndNewYork: cliffDate, vestingEndNewYork: endDate}};
}
export const buildSugarV2Parameters = config => buildParameters(config, "SugarV2Module");
export const buildFifthRoundParameters = config => buildParameters(config, "FifthRoundModule");
function main() {
  const args = Object.fromEntries(process.argv.slice(2).flatMap((item, i, all) => item.startsWith("--") ? [[item.slice(2), all[i + 1]]] : []));
  if (!args.config || !args.out) throw new Error("Usage: --config config/sugar-v2.base.json --out ignition/parameters/sugar-v2.base.json5");
  if (args.module && !["FifthRoundModule", "SugarV2Module"].includes(args.module)) throw new Error("Unsupported module");
  const result = buildParameters(JSON.parse(readFileSync(args.config, "utf8")), args.module || "SugarV2Module");
  mkdirSync(dirname(resolve(args.out)), {recursive: true}); writeFileSync(args.out, JSON.stringify(result.parameters, null, 2) + "\n");
  console.log(JSON.stringify(result.summary, null, 2));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
