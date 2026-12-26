import assert from "node:assert/strict";
import {presaleArtifact} from "./presale-artifact.mjs";
import {spawnSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, http} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {base, baseSepolia} from "viem/chains";

export function rehearsal(runId, secretName, network = "baseSepolia", transport) {
  dotenv.config({quiet: true});
  assert(["base", "baseSepolia"].includes(network), "Unsupported network");
  const chain = network === "base" ? base : baseSepolia;
  const reportPath = join("docs", "reports", `${runId}.json`), root = process.cwd();
  const state = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : {
    runId, chainId: chain.id, status: "in_progress", transactions: {}, checks: {}, phases: {}, deployments: {},
  };
  assert.equal(state.chainId, chain.id, "Report belongs to a different chain");
  let confirmedBlock = Object.values(state.transactions).reduce((latest, e) => BigInt(e.blockNumber || 0) > latest ? BigInt(e.blockNumber) : latest, 0n) || undefined;
  const stringify = v => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x.toString() : x, 2);
  const save = () => { mkdirSync(dirname(reportPath), {recursive: true}); writeFileSync(reportPath, stringify(state) + "\n"); };
  const rpc = process.env[network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const walletTransport = transport ?? http(rpc, {timeout: 30000});
  const secrets = [process.env.PRIVATE_KEY_ADMIN, process.env.SEPOLIA_PRIVATE_KEY, process.env.BASESCAN_API_KEY, rpc].filter(Boolean);
  const redact = v => secrets.reduce((s, key) => s.replaceAll(key, "[redacted]"), String(v));
  const log = v => console.log(redact(v));
  const wallet = key => {
    secrets.push(key);
    return createWalletClient({account: privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`), chain, transport: walletTransport});
  };
  const admin = wallet(process.env[network === "base" ? "PRIVATE_KEY_ADMIN" : "SEPOLIA_PRIVATE_KEY"] || "");
  const client = createPublicClient({chain, cacheTime: 0, transport: transport ?? http(rpc, {timeout: 30000, retryCount: 2})});
  const at = (name, address) => ({address, abi: presaleArtifact(name).abi});
  const read = (contract, functionName, args = [], options = {}) => client.readContract({...contract, functionName, args, blockNumber: confirmedBlock, ...options});
  async function transaction(name, send) {
    if (!state.transactions[name]) { state.transactions[name] = {hash: await send()}; save(); }
    const entry = state.transactions[name];
    const receipt = await client.waitForTransactionReceipt({hash: entry.hash, confirmations: 2, timeout: 180000});
    assert.equal(receipt.status, "success", `${name} reverted`);
    if (!confirmedBlock || receipt.blockNumber > confirmedBlock) confirmedBlock = receipt.blockNumber;
    Object.assign(entry, {blockNumber: receipt.blockNumber.toString(), status: receipt.status, gasUsed: receipt.gasUsed.toString()});
    save(); log(`${name}: ${entry.hash}`); return receipt;
  }
  async function write(name, contract, functionName, args = [], signer = admin, value = 0n) {
    return transaction(name, async () => {
      const {request} = await client.simulateContract({...contract, functionName, args, account: signer.account, value,
        blockNumber: network === "base" ? undefined : confirmedBlock});
      const gas = network === "base" ? (await client.estimateContractGas(request)) * 12n / 10n : 1_000_000n;
      return signer.writeContract({...request, gas});
    });
  }
  function check(name, actual, expected) { assert.equal(actual, expected, name); state.checks[name] = {passed: true, actual: typeof actual === "bigint" ? actual.toString() : actual}; save(); }
  async function checkRevert(name, contract, functionName, args, signer, reason, value = 0n) {
    if (state.checks[name]) return;
    await assert.rejects(client.simulateContract({...contract, functionName, args, account: signer.account, value, blockNumber: confirmedBlock}), error => String(error).includes(reason));
    state.checks[name] = {passed: true, expectedReason: reason}; save(); log(`PASS ${name}`);
  }
  function command(argv) {
    const result = spawnSync(process.execPath, argv, {cwd: root, env: {...process.env, HARDHAT_IGNITION_CONFIRM_DEPLOYMENT: "true"}, encoding: "utf8", maxBuffer: 8 * 1024 * 1024});
    log(result.stdout || "");
    if (result.status !== 0) throw new Error(redact((result.stderr || "Command failed").slice(-5000)));
    return result.stdout || "";
  }
  const cli = join("node_modules", "hardhat", "dist", "src", "cli.js");
  function deploy(module, id, parameters) {
    if (!state.deployments[id]) {
      const path = join("ignition", "parameters", "generated", `${id}.json5`);
      mkdirSync(dirname(path), {recursive: true}); writeFileSync(path, JSON.stringify(parameters, null, 2) + "\n");
      command([cli, "ignition", "deploy", module, "--network", network, "--build-profile", "production", "--parameters", path, "--deployment-id", id]);
      state.deployments[id] = {completed: true}; save();
    }
    const dir = join("ignition", "deployments", id);
    for (const line of readFileSync(join(dir, "journal.jsonl"), "utf8").trim().split(/\r?\n/)) {
      const e = JSON.parse(line);
      if (e.type === "TRANSACTION_CONFIRM" && (!confirmedBlock || BigInt(e.receipt.blockNumber) > confirmedBlock)) confirmedBlock = BigInt(e.receipt.blockNumber);
    }
    return JSON.parse(readFileSync(join(dir, "deployed_addresses.json"), "utf8"));
  }
  async function manage(action) {
    const output = command(["scripts/manageSugarMigration.mjs", "--network", "baseSepolia", "--deployment-id", runId,
      "--action", action, "--snapshot", state.snapshotFile, "--batch-size", "2"]);
    for (const hash of output.match(/0x[a-fA-F0-9]{64}/g) || []) await transaction(`manage_${action}_${hash}`, () => Promise.resolve(hash));
    confirmedBlock = await client.getBlockNumber({cacheTime: 0});
  }
  async function waitUntil(timestamp, label) {
    let lastLog = 0;
    while (true) {
      const block = await client.getBlock();
      if (block.timestamp >= timestamp) { confirmedBlock = block.number; return; }
      if (Date.now() - lastLog > 30000) { log(`${label}: waiting ${timestamp - block.timestamp}s of real testnet time`); lastLog = Date.now(); }
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  function verify(id) {
    state.verifications ??= {};
    if (state.verifications[id]?.status === "verified") return;
    command([cli, "ignition", "verify", "--network", network, id]);
    state.verifications[id] = {status: "verified", completedAt: new Date().toISOString()}; save();
  }
  return {state, reportPath, secretPath: join(root, secretName), save, stringify, redact, log, wallet, admin, client, at, read,
    transaction, write, check, checkRevert, deploy, manage, waitUntil, verify, command};
}
