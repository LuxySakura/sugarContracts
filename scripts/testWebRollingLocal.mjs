// Local-only integration of the web app's actual purchase and claim ABIs with
// fresh contracts. No fork, private key, live RPC or deployment journal.
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {basename, join} from "node:path";
import {network} from "hardhat";
import {getAddress, parseEther} from "viem";
import {webSetup, webRolling, webLaunch} from "./lib/sweet-program.mjs";
import {purchaseIds, purchaseStatus, rollingClaimsAbi} from "../../sugarcoin-test/lib/rolling-claims.ts";

// This fixture exercises the local-only post-TGE purchase route.
process.env.NODE_ENV = "development";
process.env.NEXT_PUBLIC_SWEET_PROFILE = "minutes";
const {ACTIVE_PRESALE} = await import("../../sugarcoin-test/config/presale-deployment.ts");
const {readPresaleState, executePresalePurchase} = await import("../../sugarcoin-test/lib/presale-purchase.ts");
const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const client = await viem.getPublicClient();
assert.equal(await client.getChainId(),31337);
const [deployer,buyer,...others] = await viem.getWalletClients();
const [admin,user,operator,finance,publisher,...grants] = [deployer,buyer,...others].map(w=>getAddress(w.account.address));
const addresses = {}, state = {types:{},stages:[]};
const files = readdirSync("artifacts/contracts",{recursive:true});
const artifact = name=>JSON.parse(readFileSync(join("artifacts/contracts",files.find(f=>basename(f)===name+".json"))));
function bind(alias,name,address) {
  state.types[alias]=name;
  addresses[alias]=getAddress(address);
  return addresses[alias];
}
const call = (alias,functionName,args=[])=>({address:addresses[alias],abi:artifact(state.types[alias]).abi,functionName,args});
const read = (...params)=>client.readContract(call(...params));
const ctx = {admin,user,operator,finance,publisher,state,addresses,artifact,bind,read,
  wallets:[grants[0],admin,...grants.slice(1,4)],
  check:(label,result)=>assert.ok(result,label),
  deploy:async(alias,name,args=[])=>bind(alias,name,(await viem.deployContract(name,args)).address),
  send:async(_label,alias,fn,args=[])=>deployer.writeContract(call(alias,fn,args)),
  reject:async(_label,alias,fn,args=[],role="admin")=>assert.rejects(
    client.simulateContract({...call(alias,fn,args),account:role==="admin"?admin:user})),
};
await webSetup(ctx);
state.stages.push("webSetup");
await webRolling(ctx);
state.stages.push("webRolling");
const deployment={...ACTIVE_PRESALE,deployment:{...addresses,presale:addresses.sale,usdc:addresses.cash,stage:5}};
await ctx.send("seed","cash","mint",[user,225_000000n]);
async function buy(expected){
  const sale=await readPresaleState(client,deployment);
  assert.equal(sale.address,expected);
  const hash=await executePresalePurchase({client,deployment,currency:"USDC",account:user,amount:75_000000n,
    quote:{address:sale.address,price:sale.data[0][0]},onStep(){},
    writeContract:({chainId,...request})=>{
      assert.equal(chainId,84532);
      if(request.functionName==="approve") assert.equal(request.args[0],expected);
      else assert.equal(request.address,expected);
      return buyer.writeContract({...request,account:buyer.account});
    }});
  assert.equal((await client.getTransactionReceipt({hash})).status,"success");
}
await buy(addresses.sale);
await webLaunch(ctx);
await buy(addresses.rollingSale);
await h.time.increase(240);
await buy(addresses.rollingSale);
const rolling={address:addresses.rollingSale,abi:rollingClaimsAbi};
const count=await client.readContract({...rolling,functionName:"purchaseCount",args:[user]});
assert.deepEqual(purchaseIds(count,0n),[1n,0n]);
for (const id of [0n,1n]) {
  const [amount,claimed,starts]=await client.readContract({...rolling,functionName:"purchases",args:[user,id]});
  assert.equal(purchaseStatus(BigInt(await h.time.latest()),starts,120n,480n,amount-claimed).phase,id?"locked":"releasing");
}
await buyer.writeContract({...rolling,functionName:"claim",args:[0n]});
await h.time.increase(601);
for (const id of [0n,1n]) await buyer.writeContract({...rolling,functionName:"claim",args:[id]});
assert.equal(await read("rollingReceipt","balanceOf",[user]),0n);
assert.equal(await read("receipt","balanceOf",[user]),parseEther("100"));
await buyer.writeContract(call("vault","claim"));
assert.equal(await read("token","balanceOf",[user]),parseEther("300"));
console.log("Hardhat 31337: 100 before TGE + 2 independent 100 purchases, 300 claimed through both routes.");
