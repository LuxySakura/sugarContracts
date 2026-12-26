// Usage: node scripts/sweetBaseSepolia.mjs <stage>   (Base Sepolia only)
// Each deployment has its own journal. Never change addresses or reset a live journal.
import assert from "node:assert/strict";
import {readFileSync, writeFileSync, renameSync, existsSync, readdirSync} from "node:fs";
import {basename, join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import dotenv from "dotenv";
import {createPublicClient, encodeDeployData, encodeFunctionData, getAddress, http, keccak256, stringToHex} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {baseSepolia} from "viem/chains";

const requested = process.argv.slice(2);
const stages = {
  setup: ["sweet-program","setup"], standard: ["sweet-program","standard"],
  import: ["sweet-program","historical"], launch: ["sweet-program","launch"],
  claims: ["sweet-claims","claims"], governance: ["sweet-governance","governance"],
  goods: ["sweet-goods-finance","goods"], finance: ["sweet-goods-finance","financeAccelerated"],
  capital: ["sweet-program","capital"], website: ["sweet-website","website"],
  verify: ["sweet-program","verify"],
};
const webStages = {
  webSetup: ["sweet-program","webSetup"],
  webRolling: ["sweet-program","webRolling"],
  webCheck: ["sweet-web-check","webCheck"],
  webLaunch: ["sweet-program","webLaunch"],
  webOpen: ["sweet-program","webOpen"],
};
const swapStages = {
  swapSetup: ["sweet-swap","setup"],
  swapSmoke: ["sweet-swap","smoke"],
};
const swap = Object.hasOwn(swapStages,requested[0]);
const web = Object.hasOwn(webStages,requested[0]);
const file = swap ? "docs/reports/sweet-swap-v2-84532.json" :
  web ? "docs/reports/sweet-web-minutes-84532.json" : "docs/reports/sweet-base-sepolia-20261212.json";
const stringify = v => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x.toString() : x, 2) + "\n";
const env = path => dotenv.parse(readFileSync(path));
function signer(key) {
  assert(/^(0x)?[a-f0-9]{64}$/i.test(key), "Missing test account");
  return privateKeyToAccount("0x" + key.replace(/^0x/i, ""));
}
const artifacts = readdirSync("artifacts/contracts", {recursive:true});
function artifact(name) {
  const paths = artifacts.filter(p => basename(p) === name + ".json");
  assert(paths.length === 1, "Expected one artifact for " + name);
  return JSON.parse(readFileSync(join("artifacts/contracts", paths[0]), "utf8"));
}
function testSigners() {
  const cfg = env(".env"), test = env(".env.sugar-v2-rehearsal");
  const accounts = {admin: signer(cfg.SEPOLIA_PRIVATE_KEY), user: signer(test.BUYER_A_PRIVATE_KEY),
    operator: signer(test.BUYER_B_PRIVATE_KEY), finance: signer(test.BUYER_C_PRIVATE_KEY),
    publisher: signer(test.BUYER_D_PRIVATE_KEY)};
  const roles = Object.fromEntries(Object.entries(accounts).map(([k,v]) => [k,v.address]));
  assert.equal(roles.admin, getAddress(cfg.SEPOLIA_TOKEN_ADMIN_ADDRESS));
  const grants = env(".env.presale-independent-rehearsal");
  const wallets = [grants.BUYER_A_PRIVATE_KEY, grants.BUYER_B_PRIVATE_KEY, grants.BUYER_C_PRIVATE_KEY,
    env(".env.round-vesting-smoke").BUYER_PRIVATE_KEY].map(k => signer(k).address);
  assert.equal(new Set([...Object.values(roles), ...wallets]).size, 9, "Use separate test allocations");
  wallets.splice(1,0,roles.admin);
  assert(cfg.BASE_SEPOLIA_RPC_URL, "Missing Base Sepolia RPC");
  return {accounts,roles,wallets,url:cfg.BASE_SEPOLIA_RPC_URL};
}
let active;
async function main() {
  const plan = swap ? swapStages : web ? webStages : stages;
  assert(requested.length && requested.every(s => Object.hasOwn(plan,s)), "Select stages for one deployment");
  const readOnly = requested.every(s => s === "website" || s === "verify" || s === "webCheck");
  const prior = existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : null;
  assert(prior || requested[0] === (swap ? "swapSetup" : web ? "webSetup" : "setup"),"Missing deployment journal");
  const {accounts,roles,wallets,url} = readOnly
    ? {accounts:null,roles:prior.roles,wallets:prior.wallets,url:"https://sepolia.base.org"}
    : testSigners();
  const client = createPublicClient({chain:baseSepolia, cacheTime:0, pollingInterval:1000,
    transport:http(url,{timeout:18000,retryCount:2})});
  assert.equal(await client.getChainId(),84532);
  const state = prior ??
    {chainId:84532, environment:"Base Sepolia / simulated data only", explorer:"https://sepolia.basescan.org",
      roles,wallets,addresses:{},types:{},transactions:{},checks:{},stages:[]};
  assert.equal(state.chainId,84532);
  assert.deepEqual(roles,state.roles);
  assert.deepEqual(wallets,state.wallets);
  const {addresses,types,transactions:tx} = state;
  function save(complete=false) {
    if (readOnly && !complete) return;
    writeFileSync(file+".tmp",stringify(state));
    renameSync(file+".tmp",file);
  }
  function check(label,ok) {
    assert(ok,"Failed check " + label);
    state.checks[label] = true;
    save();
  }
  const done = label => tx[label]?.status === "success";
  async function receipt(label) {
    const item = tx[label];
    if (done(label)) return item;
    assert(item.status === "pending","Review previously reverted transaction " + label);
    const r = await client.waitForTransactionReceipt({hash:item.hash, timeout:100000, pollingInterval:1000});
    assert.equal(r.transactionHash,item.hash);
    assert.equal(getAddress(r.from),roles[item.role]);
    Object.assign(item,{status:r.status,blockNumber:Number(r.blockNumber),gasUsed:String(r.gasUsed),
      effectiveGasPrice:String(r.effectiveGasPrice),l1Fee:r.l1Fee?.toString(),contractAddress:r.contractAddress ? getAddress(r.contractAddress) : undefined});
    save();
    console.log(label,r.status,item.blockNumber,r.contractAddress || "");
    assert.equal(r.status,"success","Receipt failed " + label);
    return item;
  }
  // Before broadcasting, persist the signed transaction ID. Never send a
  // replacement automatically when a provider drops the response.
  async function transact(label, to, data, role, value = 0n) {
    assert(!readOnly,"Read-only stage");
    active = label;
    if (tx[label]) {
      assert(tx[label].role === role && tx[label].to === to,"Transaction context changed");
      return receipt(label);
    }
    const account = accounts[role], from = roles[role];
    const [chain,estimated,nonce,price] = await Promise.all([client.getChainId(),
      client.estimateGas({account:from,to,data,value}),client.getTransactionCount({address:from,blockTag:"pending"}),
      client.getGasPrice()]);
    assert.equal(chain,84532);
    const gas = estimated * 13n / 10n + 18000n;
    assert(gas < 16000000n && price <= 100000000n, "Review test gas estimate");
    const raw = await account.signTransaction({chainId:84532, type:"eip1559", nonce, to, data, gas,
      maxFeePerGas:price*2n+1000000n,maxPriorityFeePerGas:1000000n,value});
    const hash = keccak256(raw);
    tx[label] = {hash,role,to,nonce,status:"pending",...(value ? {value} : {})};
    save();
    assert.equal(await client.sendRawTransaction({serializedTransaction:raw}),hash);
    return receipt(label);
  }
  function bind(alias,name,address) {
    assert(address && (!addresses[alias] || (addresses[alias] === address && types[alias] === name)),
      "Unexpected contract " + alias);
    addresses[alias] = address;
    types[alias] = name;
    save();
    return address;
  }
  function contract(alias) {
    assert(addresses[alias],"Missing deployment " + alias);
    return {address:addresses[alias],abi:artifact(types[alias]).abi};
  }
  async function deploy(alias,name,args=[]) {
    if (addresses[alias]) return bind(alias,name,addresses[alias]);
    const {abi,bytecode} = artifact(name);
    const r = await transact("deploy-"+alias,undefined,encodeDeployData({abi,bytecode,args}),"admin");
    assert(r.contractAddress && await client.getCode({address:r.contractAddress}), "No bytecode for "+alias);
    return bind(alias,name,r.contractAddress);
  }
  async function send(label,alias,functionName,args=[],role="admin",value=0n) {
    const {address,abi} = contract(alias);
    return transact(label,address,encodeFunctionData({abi,functionName,args}),role,value);
  }
  const read = (alias,functionName,args=[],blockNumber) => client.readContract({...contract(alias),functionName,args,blockNumber});
  async function reject(label,alias,functionName,args=[],role="admin",blockNumber) {
    active = label;
    try {
      await client.simulateContract({...contract(alias),functionName,args,account:roles[role],blockNumber});
    } catch (e) {
      const err = e.walk?.(x => x.name === "ContractFunctionRevertedError" || x.name === "ExecutionRevertedError");
      if (!err) throw e;
      (state.rejections ??= {})[label] = err.reason || err.data?.errorName || err.name;
      check(label,true);
      return;
    }
    assert.fail("Expected rejection " + label);
  }
  const now = async () => (await client.getBlock()).timestamp;
  async function waitUntil(t) {
    for (let left = BigInt(t)-await now(); left>0n; left=BigInt(t)-await now())
      await sleep(Math.min(60000,Number(left)*1000));
  }
  const ctx = {...roles,wallets,client,state,addresses,check,done,bind,deploy,send,read,reject,artifact,
    now,waitUntil,id:s => keccak256(stringToHex(s))};
  for (const [label,item] of Object.entries(tx)) if (item.status === "pending") await receipt(label);
  for (const s of requested) {
    if (state.stages.includes(s) && s !== "verify" && s !== "website" && s !== "webCheck") continue;
    active = s;
    const [module,fn] = plan[s];
    await (await import("./lib/"+module+".mjs"))[fn](ctx);
    if (!state.stages.includes(s)) state.stages.push(s);
    save(true);
    console.log(s,"complete",Object.keys(tx).length,"transactions",Object.keys(state.checks).length,"checks");
  }
}
main().catch(e => {
  // Do not log provider URLs, raw payloads, environment values or signed bytes.
  console.error("Stopped at",active,e.name,e.code || "",e.cause?.name || "",e.cause?.code || "");
  if (e.name === "AssertionError") console.error(e.message.split("\n")[0]);
  else {
    const reason = e.walk?.(x => x.reason)?.reason || e.details?.match(/execution reverted[: ]+([\w ._-]+)/i)?.[1];
    if (reason) console.error(String(reason).slice(0,100));
    console.error(e.stack?.split("\n").filter(x => /at .*scripts[\\/]/.test(x)).slice(0,3).join("\n"));
  }
  process.exitCode=1;
});
