# 独立第5期预售

2026-10-21 已完成 Base 主网新代币与独立第5期预售部署、两份源码验证和20项链上状态核对。2026-10-22 已继续部署正式分轮锁仓代理与 pSUGAR，完成源码验证、双向绑定、领取转账授权和第五期开售，35项链上核对通过。新代币为 `0x535c8F06Ef496c6d95527Df7A154FDE5E128f7B8`，预售为 `0x0606F5E7A1E5002e2eCA28d1dDb240ca7941CA27`。见 [主网接入记录](frontend/mainnet.md) 和 [最新部署报告](reports/round-vesting-base-mainnet-20261022.json)。

当前接收端采用 [分轮计划与 UUPS 代理](round-vesting-deployment.md)，主网和新的长期测试环境均为五轮释放时间待定：可购买凭证，不能领取该轮。历史迁移仍暂缓。原 Base Sepolia 环境使用5,000枚额度和纽约2027-01-23截止日期，其旧测试接收合约不会发放凭证，见 [原测试网接入说明](frontend/README.md)；分轮代理测试环境使用独立地址，见 [当前测试接入说明](frontend/round-vesting.md)。

## 发行与购买

部署入口为 `ignition/modules/FifthRound.ts`，只部署 `SugarCoinV2` 和 `PresaleV2`：

- 一次发行 **2亿 + 第5期额度**。默认第5期5,000万，总量2.5亿；没有部署后增发入口。
- 第5期库存自动转入预售合约，2亿迁移储备转至 `admin`。这份储备目前由管理钱包保管，尚未进入迁移托管合约。
- 第5期价格固定 **$0.75**；支持 ETH、6位精度的 USDT 和 USDC。ETH 使用有时效检查的 Chainlink ETH/USD 报价。
- 第1–4期不能在新合约启动。该入口不导入历史地址、旧币或已售统计，`legacyTokensSold` 为0，`totalTokensSold` 仅计本次第5期销售。
- 开始时间包含、截止时间不包含；暂停或到期后禁止购买。补库存不会增加可售额度。
- 新币初始禁止普通流通，管理方可以另行开启交易；流通控制与未来锁仓释放各自生效。

```mermaid
flowchart LR
    A[部署参数：额度、纽约日期、管理钱包] --> B[新代币：2亿 + 第5期额度]
    B --> C[管理钱包：2亿迁移储备]
    B --> D[独立第5期预售库存]
    E[ETH / USDT / USDC] --> D
    D --> F[锁仓接收接口：正式实现待部署]
```

旧预售 owner、旧合约暂停、历史名单与手动预售统计都不参与该入口。新币是新的资产地址；与旧币的1:1兑换另行实现。

## 部署前只改一份配置

主网配置：`config/fifth-round.base.json`。所有额度均填写人类可读的代币数量，地址填写公开地址，私钥仍仅放本地环境变量。

```json
{
  "fifthRoundTokens": "50000000",
  "fifthStartNewYork": "2026-06-21",
  "fifthEndNewYork": "2026-12-01"
}
```

上面是需调整字段的节选，保留配置中已有的 admin、支付资产、feed 等字段。将额度改为 `75000000` 会自动得到2.75亿总供应和7,500万预售库存，无需编辑 Solidity。该非默认额度已在部署与购买测试中覆盖。

日期采用 **America/New_York 当地00:00**，自动处理 EDT/EST。主网第5期已确定发售5,000万枚，截止日为纽约2026年11月30日，按当天全天可购买处理。因此 `fifthEndNewYork` 填不包含的下一天 `2026-12-01`，纽约12月1日00:00 EST关闭（北京时间12月1日13:00）。生成器会同时展示对应 TGE 和后续6个月 cliff、24个月释放的参考日期，供未来锁仓对接；本入口不会部署锁仓合约。

额度、价格和时间在部署后固定。**首次部署前**可以反复改配置、生成参数；一旦该部署记录已发送交易，修改构造参数需要使用新的 deployment id 重新部署，不能复用原链上合约改变规则。

默认主网参数：

| 项目 | 值 |
| --- | --- |
| admin / 暂存迁移储备钱包 | `0xE64eDE13945E1DfF11BE70B6657b5440BF3c4ADB` |
| 第5期额度 / 新币总量 | 5,000万 / 2.5亿 |
| 价格 | $0.75 |
| 开始 | 纽约2026-06-21 00:00，`1782014400` |
| 最后可购买日期 | 纽约2026-11-30全天 |
| 关闭 / 未来 TGE | 纽约2026-12-01 00:00 EST，`1796101200`；北京时间12月1日13:00 |
| USDT | `0xfde4c96c8593536e31f229ea8f37b2ada2699bb2` |
| USDC | `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913` |
| ETH/USD feed | `0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70` |
| 报价最长有效时间 | 3600秒 |
| vestingAddress | 初始为零地址，后续绑定 |

## 本地测试与参数生成

使用本项目当前 Node 24；参数脚本会复用 TypeScript 中的历史轮次日期，需支持 Node 原生 TypeScript 加载。

```powershell
# 在 sugarContracts 仓库根目录运行
pnpm exec tsc --noEmit
pnpm run test:fifth-round
pnpm exec hardhat test --build-profile production
pnpm run prepare:base:fifth-round
```

生成结果为 `ignition/parameters/fifth-round.base.json5`。主网已使用当前确定参数部署；这些参数同时保存在 Ignition 部署记录中，后续断点恢复与源码验证沿用原始参数。

## Base Sepolia 与主网命令

Base Sepolia 配置在 `config/fifth-round.base-sepolia.json`，额度为5,000枚、新币总量为200,005,000，USDT/USDC 为已有的测试 mock。主网配置仍为第5期5,000万、总量2.5亿。这个独立入口不会部署或运行历史迁移流程。

```powershell
pnpm run deploy:base-sepolia:fifth-round
pnpm run test:base-sepolia:fifth-round
pnpm run verify:base-sepolia:fifth-round
pnpm run manage:fifth-round -- --network baseSepolia --deployment-id sugar-fifth-round-base-sepolia-v1 --action inspect
```

本轮已执行下列主网部署和验证命令。后续复查与断点恢复使用同一 deployment id 和原始参数：

```powershell
pnpm run prepare:base:fifth-round
pnpm run deploy:base:fifth-round
pnpm run verify:base:fifth-round
pnpm run manage:fifth-round -- --network base --deployment-id sugar-fifth-round-base-v1 --action inspect
```

部署命令会先重新从配置生成参数。Base 使用 `.env` 中的 `PRIVATE_KEY_ADMIN`，Base Sepolia 使用 `SEPOLIA_PRIVATE_KEY`；RPC 和 BaseScan 验证 key 沿用项目已有配置。不要把私钥写入参数文件、命令或仓库。

新地址保存在对应 `ignition/deployments/<deployment-id>/deployed_addresses.json`：`FifthRoundModule#SugarCoinV2`、`FifthRoundModule#PresaleV2`。独立部署完成后为 `isOpen=false`；测试网联调脚本再部署并绑定接收端，完成小额三币验证，最后保持开售。

## 后续锁仓接口与启用

当前允许 `vestingAddress=0` 部署，此时无法启用或购买。未来接收合约应实现 `contracts/interfaces/IPresaleVesting.sol`：

| 方法 | 约定 |
| --- | --- |
| `vestingToken()` | 返回本次新代币地址 |
| `tgeTimestamp()` | 与第5期截止时间相同 |
| `presale()` | 返回本次预售地址，仅接受该地址的购买登记 |
| `registerPurchase(buyer,5,amount)` | 原子登记买方权益；此前相应代币已从预售转入接收合约 |

只允许预售 owner 调用一次 `setVesting`；不能更换已绑定地址。绑定时检查代币与 TGE，开售时再检查双方地址对应。当前使用 `SugarPresaleVestingUpgradeable` 的代理地址，部署、逐轮设置、升级及完整绑定顺序见 [分轮代理说明](round-vesting-deployment.md)。

```powershell
# 未来锁仓接收合约准备好以后：替换为真实地址
pnpm run manage:fifth-round -- --network base --deployment-id sugar-fifth-round-base-v1 --action bind --vesting 0xYOUR_VESTING_ADDRESS
# 接收合约完成反向绑定后启用
pnpm run manage:fifth-round -- --network base --deployment-id sugar-fifth-round-base-v1 --action start
pnpm run manage:fifth-round -- --network base --deployment-id sugar-fifth-round-base-v1 --action pause
```

支付、预售计数、代币转入和登记处于同一交易，接收失败会整体回滚。没有绑定时不会走“直接到账”路径。预售在部署时获得新代币转账权限；未来锁仓合约要在流通尚未开启时发币，还需由 token owner 授予相应 `setTransferAgent` 权限。

前端后续接入新预售地址及 `PresaleV2` ABI；用 `rounds(5).cap`、`roundWindows(5)`、`isRoundOpen()` 显示额度和开售状态，避免只凭前端阶段常量启用购买。USDT/USDC 的 approve 对象为新预售地址。历史迁移、手动预售名单和统一领取界面均留待后续任务。
