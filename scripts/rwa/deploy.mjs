import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from "node:fs";
import {dirname, resolve} from "node:path";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, http, keccak256, parseUnits, stringToHex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {baseSepolia} from "viem/chains";
import profile from "../../config/rwa-test-profile.v1.json" with {type: "json"};

dotenv.config({quiet: true});
dotenv.config({path: process.env.RWA_TEST_WALLETS_FILE || ".env.presale-independent-rehearsal", quiet: true});

const contracts = {
  equity: ["rwa", "SugarEquityToken"],
  vesting: ["rwa", "PresaleAllocationVesting"],
  locks: ["rwa", "SugarLockPool"],
  dividends: ["rwa", "DividendDistributor"],
  goods: ["rwa", "SugarGoodsToken"],
  goodsController: ["rwa", "GoodsController"],
  payment: ["mocks", "MockERC20"],
  price: ["rwa/testing", "TestGoodsPriceSource"],
};

const readArtifact = (key) => {
  const [folder, name] = contracts[key];
  return JSON.parse(readFileSync("artifacts/contracts/" + folder + "/" + name + ".sol/" + name + ".json", "utf8"));
};

const id = (value) => keccak256(stringToHex(value));
const json = (value) => JSON.stringify(value, (_, current) => typeof current === "bigint" ? current.toString() : current, 2) + "\n";
const atomic = (path, value) => {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path + ".tmp", json(value));
  renameSync(path + ".tmp", path);
};
const account = (name) => {
  const key = process.env[name];
  assert(/^0x[\da-f]{64}$/i.test(key || ""), name + " is missing or invalid");
  return privateKeyToAccount(key);
};

async function main() {
  const [action, deploymentId, webDirectory] = process.argv.slice(2);
  if (action === "abis") {
    assert(deploymentId, "Provide output ABI JSON path");
    atomic(resolve(deploymentId), Object.fromEntries(Object.keys(contracts).map(key => [key, readArtifact(key).abi])));
    return;
  }
  assert(["deploy", "seed", "rehearse"].includes(action) && /^[a-z0-9][a-z0-9-]{2,60}$/.test(deploymentId || ""),
    "Usage: node scripts/rwa/deploy.mjs deploy|seed|rehearse <deployment-id> [web config/rwa directory]");
  assert(process.env.BASE_SEPOLIA_RPC_URL, "BASE_SEPOLIA_RPC_URL is required");
  const transport = http(process.env.BASE_SEPOLIA_RPC_URL, {timeout: 15_000, retryCount: 2});
  const client = createPublicClient({chain: baseSepolia, cacheTime: 0, transport});
  assert.equal(await client.getChainId(), profile.chainId, "RPC is not Base Sepolia");
  const admin = account("SEPOLIA_PRIVATE_KEY");
  const investorA = account("BUYER_A_PRIVATE_KEY");
  const investorB = account("BUYER_B_PRIVATE_KEY");
  assert.equal(new Set([admin.address, investorA.address, investorB.address]).size, 3, "Distinct test actors required");
  const actors = {admin: admin.address, reserve: admin.address, ledger: admin.address, finance: admin.address,
    operations: admin.address, publisher: admin.address, investorA: investorA.address, investorB: investorB.address};
  const journal = resolve("config/generated/rwa/" + deploymentId + ".json");
  const state = existsSync(journal) ? JSON.parse(readFileSync(journal, "utf8")) : {
    environment: "test", chainId: profile.chainId, deploymentId, profileVersion: profile.version, abiVersion: "v1",
    sourceCommit: execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(),
    explorer: baseSepolia.blockExplorers.default.url, rpcEnvironment: "BASE_SEPOLIA_RPC_URL",
    publicRpc: baseSepolia.rpcUrls.default.http[0], actors,
    cashDecimals: profile.cash.decimals, contracts: {}, transactions: {},
  };
  assert.equal(state.chainId, profile.chainId, "Journal belongs to another chain");
  assert.deepEqual(state.actors, actors, "Journal belongs to different actors");
  state.publicRpc ??= baseSepolia.rpcUrls.default.http[0];
  const persist = () => atomic(journal, state);
  const wallet = (signer) => createWalletClient({account: signer, chain: baseSepolia, transport});
  async function transaction(name, send) {
    if (!state.transactions[name]) {
      state.transactions[name] = {hash: await send()};
      persist();
    }
    const entry = state.transactions[name];
    const receipt = await client.waitForTransactionReceipt({hash: entry.hash, confirmations: 2, timeout: 120_000});
    assert.equal(receipt.status, "success", name + " reverted");
    entry.blockNumber = receipt.blockNumber.toString();
    entry.status = receipt.status;
    persist();
    console.log(name, entry.hash);
    return receipt;
  }

  async function deploy(key, args) {
    if (state.contracts[key]) {
      const code = await client.getCode({address: state.contracts[key].address});
      assert(code && code !== "0x", "Missing contract code: " + key);
      return state.contracts[key].address;
    }
    const {abi, bytecode} = readArtifact(key);
    const receipt = await transaction("deploy-" + key, () => wallet(admin).deployContract({abi, bytecode, args}));
    assert(receipt.contractAddress, "Missing deployed address: " + key);
    state.contracts[key] = {name: contracts[key][1], address: receipt.contractAddress,
      transactionHash: receipt.transactionHash, blockNumber: receipt.blockNumber.toString(), verification: "unverified"};
    persist();
    return receipt.contractAddress;
  }

  function contract(key) {
    return {abi: readArtifact(key).abi, address: state.contracts[key].address};
  }
  const read = (key, fn, args = []) => client.readContract({...contract(key), functionName: fn, args});
  const send = (name, key, fn, args, signer = admin) => transaction(name, async () => {
    const {request} = await client.simulateContract({...contract(key), functionName: fn, args, account: signer});
    return wallet(signer).writeContract(request);
  });
  const sugar = (value) => parseUnits(value, profile.token.decimals);
  const cash = (value) => parseUnits(value, profile.cash.decimals);
  const timestamp = async () => (await client.getBlock()).timestamp;
  const saveManifest = () => {
    if (!webDirectory) return;
    atomic(resolve(webDirectory, "abis.v1.json"), Object.fromEntries(Object.keys(contracts).map(key => [key, readArtifact(key).abi])));
    atomic(resolve(webDirectory, "test-profile.v1.json"), profile);
    atomic(resolve(webDirectory, "deployment.json"), state);
  };

  if (action === "deploy") {
    const equity = await deploy("equity", [profile.token.name, profile.token.symbol, actors.reserve, sugar(profile.token.total)]);
    await deploy("vesting", [equity, actors.admin, actors.ledger]);
    await deploy("locks", [equity, BigInt(profile.lock.durationSeconds)]);
    const payment = await deploy("payment", [profile.cash.name, profile.cash.symbol, profile.cash.decimals]);
    await deploy("dividends", [payment, actors.admin, actors.finance]);
    const goods = await deploy("goods", [profile.goods.name, profile.goods.symbol, actors.admin,
      BigInt(profile.goods.kilogramsPerUnit), profile.goods.grade]);
    const price = await deploy("price", [actors.admin, actors.publisher]);
    const controller = await deploy("goodsController", [goods, payment, price, actors.reserve, actors.admin,
      actors.operations, BigInt(profile.goods.pickupSeconds)]);
    await send("bind-goods", "goods", "bindController", [controller]);
    saveManifest();
    return;
  }

  assert.equal(Object.keys(state.contracts).length, Object.keys(contracts).length, "Deploy all contracts first");
  const addr = (key) => state.contracts[key].address;
  const batch = id(deploymentId + ":" + profile.ledger.batch);
  const allocations = profile.ledger.rows.map(row => ({
    id: id(row.id), beneficiary: actors[row.role], amount: sugar(row.amount),
  }));
  const total = allocations.reduce((sum, row) => sum + row.amount, 0n);
  const goods = profile.goods;
  if (action === "seed") {
    await send("import-ledger", "vesting", "importAllocations", [batch, allocations.map(row => row.id),
      allocations.map(row => row.beneficiary), allocations.map(row => row.amount)]);
    await send("fund-vesting", "equity", "transfer", [addr("vesting"), total]);
    state.goodsSeed ??= {
      quoteExpires: ((await timestamp()) + BigInt(goods.quoteSeconds)).toString(),
      reportExpires: ((await timestamp()) + BigInt(goods.reportSeconds)).toString(),
    };
    persist();
    const expires = BigInt(state.goodsSeed.reportExpires);
    await send("publish-test-price", "price", "publishQuote", [1n, BigInt(state.goodsSeed.quoteExpires), cash(goods.price), cash(goods.fee)]);
    await send("publish-test-resources", "goodsController", "publishResources", [1n, expires,
      expires + BigInt(goods.pickupSeconds), BigInt(goods.warehouseUnits), goods.warehouseLimitBps,
      BigInt(goods.supplyUnits), BigInt(goods.otherCommitments)]);
    await send("mint-buyer-cash", "payment", "mint", [actors.investorB, (cash(goods.price) + cash(goods.fee)) * BigInt(goods.orderUnits)]);
    await send("mint-demo-dividend-cash", "payment", "mint", [actors.finance, cash(profile.dividend.cash)]);
    if (!state.transactions["activate-ledger"]) {
      const starts = (await timestamp()) + BigInt(profile.ledger.startDelaySeconds);
      const cliff = starts + BigInt(profile.ledger.cliffSeconds);
      state.batch = {id: batch, ledgerVersion: profile.ledger.version, starts: starts.toString(), cliff: cliff.toString(),
        end: (cliff + BigInt(profile.ledger.releaseSeconds)).toString(), total: total.toString()};
      persist();
    }
    const schedule = state.batch;
    await send("activate-ledger", "vesting", "activate", [batch, total, BigInt(schedule.starts), BigInt(schedule.cliff), BigInt(schedule.end)]);
    saveManifest();
    return;
  }

  assert(state.batch && state.transactions["activate-ledger"]?.status === "success", "Seed and activate first");
  const units = BigInt(goods.orderUnits);
  const delivery = BigInt(goods.deliveryUnits);
  const maximum = units * (cash(goods.price) + cash(goods.fee));
  await send("approve-goods-payment", "payment", "approve", [addr("goodsController"), maximum], investorB);
  await send("buy-goods", "goodsController", "buy", [units, 1n, 1n, maximum], investorB);
  await send("approve-pickup-escrow", "goods", "approve", [addr("goodsController"), units], investorB);
  const pickup = await send("request-pickup", "goodsController", "requestPickup", [units], investorB);
  const pickupLog = pickup.logs.find(log => log.address.toLowerCase() === addr("goodsController").toLowerCase()
    && log.topics[0] === id("PickupRequested(uint256,address,uint256,uint64)"));
  assert(pickupLog, "Missing pickup event");
  const order = BigInt(pickupLog.topics[1]);
  await send("approve-pickup", "goodsController", "approvePickup", [order]);
  await send("partial-delivery", "goodsController", "recordDelivery", [order, id(deploymentId + ":delivery-1"), delivery]);
  const orderState = await read("goodsController", "orders", [order]);
  assert.equal(orderState[4], delivery);
  assert.equal(orderState[3] - orderState[4], units - delivery);
  const wait = async (target) => {
    while (await timestamp() < target) await new Promise(resolve => setTimeout(resolve, 5_000));
  };
  console.log("Waiting for the original cliff to pass");
  await wait(BigInt(state.batch.cliff) + 2n);
  await send("investor-a-claim", "vesting", "claim", [allocations[0].id], investorA);
  const locked = sugar(profile.lock.demoAmount);
  await send("approve-lock", "equity", "approve", [addr("locks"), locked], investorA);
  const lockReceipt = await send("lock-sugar", "locks", "lock", [locked], investorA);
  const lockedLog = lockReceipt.logs.find(log => log.address.toLowerCase() === addr("locks").toLowerCase()
    && log.topics[0] === id("Locked(uint256,address,uint256,uint64,uint64)"));
  assert(lockedLog, "Missing lock event");
  const lock = BigInt(lockedLog.topics[1]);
  const lockState = await read("locks", "positions", [lock]);
  await wait(lockState[3]);
  await send("withdraw-locked-sugar", "locks", "withdraw", [lock], investorA);
  await send("investor-b-final-claim", "vesting", "claim", [allocations[1].id], investorB);
  state.rehearsal = {order: order.toString(), delivered: delivery.toString(), remaining: (units - delivery).toString(),
    lock: lock.toString(), lockStarts: lockState[2].toString(), lockEnds: lockState[3].toString()};
  persist();
  saveManifest();
}

try {
  await main();
} catch (error) {
  const secrets = Object.entries(process.env).filter(([key, value]) =>
    value && /PRIVATE_KEY|RPC_URL|API_KEY/.test(key)).map(([, value]) => value);
  console.error(secrets.reduce((message, secret) => message.replaceAll(secret, "[redacted]"), error.shortMessage || error.message));
  process.exitCode = 1;
}
