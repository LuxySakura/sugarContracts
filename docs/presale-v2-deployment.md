# 归档：独立第五期预售与统一锁仓

此文为此前使用旧代币的方案记录。当前采用新代币并先构建独立第5期，迁移与锁仓暂缓，执行入口见 [当前第5期部署说明](fifth-round-deployment.md)。不要使用下文旧方案命令部署当前方案。

`PresaleV2` 只销售第五期；第一至第四期仅展示固定区块的历史已售统计，不能重新启用。第五期上限 5,000 万 SUGAR，固定 $0.75；每个历史轮次上限 5,000 万，历史总计最多 2 亿，累计统计上限 2.5 亿。旧轮次未售额度不会滚入第五期。

新合约部署、快照登记和领取均不调用旧预售，不要求旧 owner 签名或暂停旧合约。`previousPresale` 仅保存来源地址，`legacySnapshotChainId` / `legacySnapshotBlock` 保存快照链及区块，`legacyTokensSold` 保存固定历史总量。`totalTokensSold` = 固定历史总量 + 新合约第五期实际销售；它不会跟踪截止区块后的旧合约成交。

现有主网 SUGAR 总供应为 2 亿枚，没有对外 `mint` 或可用升级入口。2.5 亿是预售累计统计上限，不会增加代币供应；若要让 2.5 亿枚同时成为未领取锁仓义务，现有供应无法覆盖。当前固定历史仅 37.827503384125 枚，第五期 5,000 万枚可从现有供应中备资。测试 mock 具备足够供应测试 2.5 亿边界，不代表主网已经具备该数量或可以增发。

```mermaid
flowchart TB
  Old[旧四期预售] -->|指定区块的只读查询| Export[快照导出与历史结算核对]
  Export -->|分批 registerLegacySnapshot 并 sealLegacySnapshot| Vest[统一 PresaleVesting]
  Admin[新管理方] -->|迁入实际资产后 importLegacyAllocations| Vest
  Holder[历史持有人] -->|approve 后 migrateLegacyTokens| Vest
  Buyer[第五期买方] -->|ETH / USDT / USDC| Sale[独立 PresaleV2 第五期]
  Sale -->|购买交易内转入资产并 registerPurchase| Vest
  Vest -->|统一 claim| Buyer
```

## 固定区块快照的信任边界

这里采用管理钱包核对、登记并封存完整名单的方案，没有增加 Merkle、文件哈希或自定义部署门禁。链上限制地址只能登记一次、登记总量必须与固定总额一致、封存后不能改写；**链上不能自行证明管理员提交的逐地址历史额度或历史结算是否正确**。导出工具负责按固定区块读取购买额度，管理钱包负责核对名单及实际结算。保留快照 JSON 和登记交易作为操作记录。

`amount` 固定在截止区块；`alreadyClaimed` 应覆盖同一份历史权益在迁移交接前已经完成的结算，不能遗漏截止后、迁移前的旧领取。封存后不能修改该数，因此应先处理同一剩余权益仍可在别处领取的情况，再封存和办理入库。

旧预售直接把代币交给买方，不能把原钱包余额仍保留的同一份资产再登记为未领取义务：

| 历史情况 | 快照 alreadyClaimed 与实际备资 |
| --- | --- |
| 已全部交付并由买方继续持有 | alreadyClaimed = 原始购买量，无新增领取义务；不会重新锁住外部钱包 |
| 买方同意重新锁仓 | 按已核对的结算口径登记，用户实际迁入 amount - alreadyClaimed |
| 一部分已经结算 | alreadyClaimed = 已结算数，剩余实际转入统一锁仓 |
| 权益仍在另一个旧锁仓 | 先核对其资产迁出能力和旧领取义务；复制名单不能使旧领取资格失效 |

旧管理员失联时，新管理员不能提取旧预售库存、失联钱包资产，或强制划转普通用户代币。新部署也不能关闭旧入口。截止区块后的旧购买不在本次快照内，应单独处理，前端须明确展示新地址与历史截止区块。

## 时间与支付参数

生产时间唯一来源为 `config/presale.ts`，按纽约自然月及夏令时计算：

| 节点 | 纽约时间 | Unix 秒 |
| --- | --- | --- |
| 第五期开始 | 2026-06-21 00:00 EDT | 1782014400 |
| 第五期结束 / TGE | 2027-01-23 00:00 EST | 1800680400 |
| 六个月 cliff 结束 | 2027-07-23 00:00 EDT | 1816315200 |
| 随后 24 个月全部释放 | 2029-07-23 00:00 EDT | 1879473600 |

销售区间为 `[startTime, endTime)`。TGE 解锁比例为 0，cliff 时刻仍为零，此后按秒线性释放。价格与时间部署后不能修改。USDT、USDC 必须是 6 位精度，按 $1 计价；SUGAR 为 18 位。ETH 使用有效且未超过 `maxEthPriceAge` 的 ETH/USD 报价。代币数量向下取整，超额不部分成交，整笔回滚。

## 1. 编译、测试与全新测试网演练

```powershell
# 在 sugarContracts 仓库根目录运行
pnpm exec tsc --noEmit
pnpm exec hardhat test --build-profile production
pnpm run rehearse:base-sepolia:presale-v2
```

`test/presaleV2.test.ts` 集中覆盖本模块及快照导出工具。演练脚本只允许链 84532，部署隔离的受限 SUGAR、测试稳定币和原版预售；生成前四期历史后把旧 owner 转至不可用测试地址，保持旧第四期 active，并在截止后继续成交。然后部署新预售、固定快照登记/封存、ETH/USDT/USDC 实购、历史管理导入与用户迁入、部分和最终领取、重复领取拦截。

当前演练使用新的 `presale-v2-independent-base-sepolia-20261021-v1` 记录，不复用旧迁移版。相同 run id 重跑用于恢复，完成后不会再发重复交易；如需另一轮全新演练，修改脚本顶部 run id。买方私钥只写入被忽略的 `.env.presale-independent-rehearsal`，报告不包含私钥。

短周期参数仅用于测试；报告中的演练合约到期后不能继续进行购买测试。持续前端测试需另建时间窗口。不能把短周期时间或测试代币带到主网。

## 2. 导出固定区块历史名单

主网参数当前采用区块 `52891603` 作为明确的历史截止点。导出工具只读，不需要任何管理员私钥：

```powershell
pnpm run export:presale-snapshot -- --network base --presale 0x512C748222Adc10F251655a16812199D44938a2a --block 52891603 --out config/generated/presale-v2-base.snapshot.json
```

需要能读取历史状态的 RPC。可通过 `--rpc https://mainnet.base.org` 临时指定端点；不要把带密钥的 RPC 放进共享命令记录。默认用历史事件发现买方，自动寻找部署区块并缩小不被 RPC 接受的日志范围。已知事件起始块可用 `--from-block NUMBER`；已有完整地址数组可用 `--buyers FILE`。所有购买额度与统计查询都固定到 `--block`，并确认逐地址合计等于该区块总已售量，遗漏买方时不生成成功结果。

当公共 RPC 限制历史日志查询时，可从 Base Blockscout 地址日志提取买方，在固定区块核对总量。使用 `--buyers` 时，将示例路径替换为本地已核验的完整地址数组文件。逐地址输入与导出快照仅保存在本地。

```powershell
pnpm run export:presale-snapshot -- --network base --presale 0x512C748222Adc10F251655a16812199D44938a2a --block 52891603 --buyers config/generated/presale-v2-base.buyers.json --rpc https://mainnet.base.org --out config/generated/presale-v2-base.snapshot.json
```

导出文件包含 `legacySnapshot` 构造参数、各期实际状态和逐地址 `records`。`alreadyClaimed` 默认是 `null`，必须由管理方根据实际交付/旧领取记录核对为最小单位的十进制字符串，不能默认填 0。导出日期不决定释放起点，所有已迁入权益仍用统一生产时间表。

将导出文件的 `legacySnapshot` 写入 `ignition/parameters/presale-v2.base.json5`。`source`、`chainId`、`blockNumber`、四期 `soldByRound` 必须来自同一快照。没有历史时可使用全部为零的空快照；即便没有历史，新预售也只开放第五期。

## 3. 部署与源码验证

`.env` 使用现有 `PRIVATE_KEY_ADMIN`、`BASE_RPC_URL`、`BASESCAN_API_KEY`；测试网使用 `SEPOLIA_PRIVATE_KEY` 与 `BASE_SEPOLIA_RPC_URL`。参数文件显式配置最终 admin，私钥不写入参数。部署者先绑定锁仓，再由 Ignition 将其 owner 转给最终 admin；预售 owner 从构造时即为最终 admin。

```powershell
pnpm run deploy:base:presale-v2
pnpm run verify:base:presale-v2
```

新主网 deployment id 为 `presale-v2-independent-base-v1`，避免复用已部署旧实现的记录。查看地址：

```powershell
Get-Content ignition/deployments/presale-v2-independent-base-v1/deployed_addresses.json
```

键为 `PresaleV2Module#PresaleV2`、`PresaleV2Module#PresaleVesting`。中断后使用原命令和相同 deployment id 恢复；验证失败单独重试 verify，不需要重新部署或清理目录。源码验证用于公开源码，不是自定义哈希门禁。

测试网模板命令为 `deploy:base-sepolia:presale-v2` / `verify:base-sepolia:presale-v2`；模板的稳定币地址仍需实际填写，空快照模板不包含历史。完整演练应使用第一步专用脚本。

## 4. SUGAR 权限、第五期备资与启用

由仍可用的 token admin 对现有主网 SUGAR 调用 `grantRole(TRANSFER_ROLE(), NEW_VESTING)`。接收方有权限即可购买入库，锁仓作为发送方有权限即可领取，无需给普通买方授权或开启全局交易。供资钱包向新预售转账也必须满足原代币限制；可由有角色的持币钱包备资，或临时授权新预售作为接收方，转入后撤销其临时角色。SUGAR 必须处于未 pause 状态。

从**实际可控制**的钱包向新预售转入 50,000,000 SUGAR，即 `50000000000000000000000000`。旧库存不会自动迁出，新部署也不增加 SUGAR 总供应。

核对以下读取结果：

- 预售 `owner / saleToken / vesting / previousPresale / legacySnapshotChainId / legacySnapshotBlock / legacyTokensSold`。
- `currentRoundIndex == 5`、`rounds(5)` 的 cap 为 50m、price 为 `750000000000000000`、`roundWindows(5)` 为生产时间。
- 锁仓 `owner / presale / vestingToken`、快照来源及三个释放时间戳。

新预售 owner 调用 `startRound(5, 750000000000000000)`。初始销售关闭，库存不足不能启用；时间未到不能购买，结束后自动拒绝。`pauseRound()` 暂停，补足剩余库存后同一 startRound 可恢复。第一至第四期始终不能启用。

## 5. 分批登记并封存完整历史快照

以下为真实可运行的脚本；管理签名账户必须是新统一锁仓 owner。管理工具校对来源、链、区块、代币和固定总额，并跳过已经正确完成的记录；遇到已登记值不同会停止，不能覆盖。

```powershell
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action inspect
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action register --snapshot config/generated/presale-v2-base.snapshot.json --batch-size 40
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action seal
```

`registerLegacySnapshot([{beneficiary, amount, alreadyClaimed}, ...])` 仅登记快照，不产生领取义务，也不转入资产。每地址只能登记一次，amount 必须为正，alreadyClaimed 在 0 至 amount 之间；总登记量不超过固定历史总量。`sealLegacySnapshot()` 仅在全部总量登记齐全时成功，封存后所有人都不能改写。错误数据不可重置，注册前应审阅明细。

所有登记、封存和历史入库都须在 TGE 前完成。第五期购买不需要等待历史处理完成；后续登记不能覆盖第五期权益。

## 6. 实际资产迁入、历史导入与关闭

管理导入前实际转入统一锁仓的资产至少覆盖对应记录的 `amount - alreadyClaimed`，不能挪用已为第五期买方入库的代币。

```powershell
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action import --snapshot config/generated/presale-v2-base.snapshot.json --batch-size 40
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action close
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action inspect
```

ABI 已更新：管理入库为 `importLegacyAllocations(address[])`，只提交封存名单内地址，不能重新填写额度/已结算数。批内任意重复、名单外地址或总备资不足时整批回滚。

用户迁入路径：先读取 `legacySnapshot(user)` 的 amount / alreadyClaimed，批准 SUGAR 给 **NEW_VESTING**，额度为二者差值，再调用无参数 `migrateLegacyTokens()`。它原子转入剩余数量并记账，失败则全部回滚；已全额结算时无需额外转币。两条路径共享 `legacyImported(user)`，用户迁入后管理脚本会跳过该地址。所有历史记录入库后，`closeLegacyImport()` 永久关闭历史入口，不影响新购买或正常领取。

统一账本：

- `allocations` = 已入库历史原始额度 + 第五期购买额度。
- `claimedAmounts` = 已承认历史结算 + 统一合约后续领取。
- `outstandingObligation` = `totalAllocated - totalClaimed`，实际余额必须足额覆盖。
- 每条历史的释放进度和第五期进度分别抵扣已领，历史已经全额结算不会消耗第五期可领取数量。
- 所有已迁入权益统一通过 `claim()` 领取，无 Merkle proof；收款地址固定为调用者。

## 7. 三币小额实购与前端接入

普通买方分别测试 ETH、USDT、USDC。稳定币 approve spender 为 **NEW_PRESALE**，然后调用 `buyWithUSDT(uint256)` / `buyWithUSDC(uint256)`；ETH 调用 `buyWithETH()` 附带 value。0.75 USDT/USDC（`750000` 最小单位）各获得 1 SUGAR 额度，ETH 按回执所在区块的报价核对。

检查买方 SUGAR 钱包不因第五期购买增加、`purchasedTokens` 与锁仓 `allocations` 增量相等、收款正确、锁仓余额覆盖义务、cliff 前 claim 模拟回滚。主网无需发送注定失败的领取交易，也不能修改生产时间来测试实际释放；实际部分/到期领取由短周期测试网验证。

前端使用新地址和对应编译产物的 `abi` 字段：

```text
artifacts/contracts/PresaleV2.sol/PresaleV2.json
artifacts/contracts/legacy/PresaleVesting.sol/PresaleVesting.json
```

配置 `presaleMaxStage: 5`，购买按钮结合 `isRoundOpen()`、剩余额度及网络 8453。展示统一 `allocations / claimedAmounts / claimableAmount` 与快照截止点；历史快照登记不等于已完成资产迁入。不要再把旧 `purchasedTokens` 加到已经包含历史的统一额度或总销售量中。领取使用新锁仓 `claim()`，不能继续使用原 Merkle 合约 ABI。

销售收款可由新 owner 使用 `withdrawFunds(USDT/USDC/address(0))` 提取；活动轮次的 SUGAR 库存不能提走，统一锁仓没有管理员提款入口。

## 验证记录

独立版本结果见 [Base Sepolia 演练报告](presale-v2-base-sepolia-rehearsal.md)。原先需要旧合约暂停的版本仅保留为 [历史演练记录](presale-v2-base-sepolia-rehearsal-legacy-migration.md)，不作为独立版本的验证依据。主网具体状态和剩余备资事项见 [主网准备](presale-v2-mainnet-preparation.md)。
