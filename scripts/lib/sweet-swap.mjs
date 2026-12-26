// Independent, resumable Base Sepolia commodity trial. Never launch or modify the presale.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseEventLogs, zeroAddress} from "viem";

const price = 10n ** 18n; // renew the test oracle's existing 1 USD/t
const dollar = 1_000_000n;
const day = 86400n;

export async function setup({state,bind,deploy,admin,finance,operator,id,send,read,check,now,done}) {
  const standard = JSON.parse(readFileSync("docs/reports/sweet-base-sepolia-20261212.json","utf8"));
  assert.equal(standard.chainId,84532);
  assert.deepEqual(state.roles,standard.roles);
  const usdc = bind("cash","MockERC20",standard.addresses.cash);
  const usdt = bind("usdt","MockERC20",standard.addresses.usdt);
  const oracle = bind("oracle","SugarPriceOracle","0xdC2dc5D5B668c6f80F298489aCb7a342C16ffB6f");
  check("oracleUpdater",await read("oracle","hasRole",[await read("oracle","PRICE_UPDATER_ROLE"),admin]));
  check("expectedTestPrice",await read("oracle","sugarUsdPricePerTon") === price);
  check("ethRate",await read("oracle","getLatestNativeUsdPrice") > 0n);
  const grade = "Test IC45";
  const pool = await deploy("supply","CommoditySupplyPool",[admin,id(grade),id("swap-test-location"),day]);
  await send("supplyRole","supply","grantRole",[id("SUPPLY_ROLE"),operator]);
  await send("pauseRole","supply","grantRole",[id("PAUSER_ROLE"),admin]);
  for (const kg of [1000n,250n]) {
    const goods = "goods"+kg, sale = "commodity"+kg;
    const token = await deploy(goods,"SugarGoodsToken",["Test sugar "+kg+" kg","tG"+kg,admin,kg,grade]);
    const controller = await deploy(sale,"CommodityControllerV2",[
      admin,pool,token,usdc,usdt,oracle,finance,id("swap-v2-usdc-refunds-"+kg),1000n/kg,3600n,
    ]);
    await send("bind"+kg,goods,"bindController",[controller]);
    await send("register"+kg,"supply","registerSeries",[controller]);
    await send("ops"+kg,sale,"grantRole",[id("OPERATIONS_ROLE"),operator]);
    check("bound"+kg,await read(goods,"controller") === controller && await read(sale,"oracle") === oracle
      && await read("supply","kilogramsPerUnit",[controller]) === kg);
    console.log("Test series",String(kg),controller,token);
  }
  const measuredAt = await now();
  if (!done("renew") && measuredAt > await read("oracle","sugarPriceUpdatedAt") + await read("oracle","maxSugarPriceAge")) {
    await send("renew","oracle","updateSugarUsdPrice",[price]);
  }
  await send("report","supply","publishReport",[{
    measuredAt,expires:measuredAt+90n*day,supplyThrough:measuredAt+91n*day,
    warehouseBps:8000,supplyBps:8000,warehouseKg:20000n,inventoryKg:12000n,netOutputKg:3000n,
    externalObligationsKg:0n,deliveredAtMeasurement:0n,evidence:id("swap-v2-synthetic-supply")
  }],"operator");
  check("priceLive",await read("oracle","getLatestSugarUsdPricePerTon") === price);
  check("capacity",await read("commodity1000","availableUnits") === 12n && await read("commodity250","availableUnits") === 48n);
  console.log("Test supply",pool,"from",state.transactions["deploy-supply"].blockNumber);
}

export async function smoke({state,client,admin,user,finance,id,send,read,reject,check,addresses,now,artifact}) {
  assert(state.stages.includes("swapSetup"));
  const deadline = (await now()) + 1800n;
  const large = "commodity1000", small = "commodity250";
  const abi = artifact("CommodityControllerV2").abi;
  async function confirm(tx,sale,buyer,asset,units) {
    const receipt = await client.getTransactionReceipt({hash:tx.hash});
    const events = parseEventLogs({abi,logs:receipt.logs,eventName:"Purchased"});
    const p = events[0]?.args;
    check("purchased-"+asset,events.length === 1 && events[0].address.toLowerCase() === addresses[sale].toLowerCase()
      && p.buyer === buyer && p.units === units && p.asset === asset && p.supplyVersion === 1n
      && p.pricePerTon === price && p.usd18 === price && (asset === zeroAddress ?
        p.nativeUsd > 0n && p.paid === (price*price+p.nativeUsd-1n)/p.nativeUsd : p.paid === dollar));
    console.log("Purchased",asset,"paid",String(p.paid),tx.hash);
  }
  await reject("stalePrice",large,"buyWithUSDC",[1n,price+1n,1n,dollar,deadline],"user");
  await reject("wrongReport",large,"buyWithUSDC",[1n,price,2n,dollar,deadline],"user");
  await reject("badStep",small,"buyWithUSDT",[1n,price,1n,dollar,deadline],"user");
  for (const [token,sale,method,qty] of [["cash",large,"buyWithUSDC",1n],["usdt",small,"buyWithUSDT",4n]]) {
    await send("mint"+token,token,"mint",[user,dollar]);
    await send("approve"+token,token,"approve",[addresses[sale],dollar],"user");
    const tx = await send(method,sale,method,[qty,price,1n,dollar,deadline],"user");
    await confirm(tx,sale,user,addresses[token],qty);
  }
  const [,,cost] = await read(large,"previewPurchase",[1n,zeroAddress]);
  const value = cost + cost/100n;
  assert(value > 0n && value <= 10n**15n,"Review test ETH requirement");
  const eth = await send("buyWithETH",large,"buyWithETH",[1n,price,1n,deadline],"admin",value);
  await confirm(eth,large,admin,zeroAddress,1n);
  check("noETHRetained",await client.getBalance({address:addresses[large]}) === 0n);
  // Retire the USDT lot through the agreed USDC refund path.
  await send("escrowApproval","goods250","approve",[addresses[small],4n],"user");
  await send("pickup",small,"requestPickup",[4n,id("swap-v2-test-pickup")],"user");
  check("testBuyer",(await read(small,"order",[1n])).buyer === user && await read(small,"treasury") === finance);
  await send("refundApproval","cash","approve",[addresses[small],dollar],"finance");
  await send("refundOffer",small,"offerRefund",[1n,4n,dollar,id("swap-v2-test-refund")],"finance");
  await send("refundAccept",small,"acceptProposal",[1n,1n],"user");
  const order = await read(small,"order",[1n]);
  check("refund",order.status === 3 && order.refunded === 4n && await read("goods250","totalSupply") === 0n);
  check("supplyAfter",await read("supply","outstandingKg") === 2000n && await read(large,"availableUnits") === 10n
    && await read(small,"availableUnits") === 40n && await read("goods1000","totalSupply") === 2n);
}
