# 第5期凭证与释放时间待定模式

本文记录此前单一计划、不可升级的接收端。当前使用 [分轮计划与 UUPS 代理部署说明](round-vesting-deployment.md)；不要再用本文入口部署新的正式接收端。

2026-10-22：接收端默认以“释放时间待定”状态部署，先购买并取得 pSUGAR，管理员之后一次性设置并永久固定释放时间。尚未部署、绑定或启用本方案的主网接收端。已部署的 Base 主网 SUGAR 和第5期预售地址继续使用，无需重新发行真实 SUGAR。

```mermaid
flowchart LR
    U[买方钱包] -->|ETH / USDT / USDC| P[已部署的 PresaleV2]
    P -->|购买对应的真实 SUGAR| V[SugarPresaleVesting 托管与释放]
    P -->|registerPurchase| V
    V -->|1:1 铸造 pSUGAR 凭证| U
    U -->|官网调用 claim| V
    V -->|销毁本次领取量的 pSUGAR| R[SugarPresaleReceipt]
    V -->|转出已解锁的真实 SUGAR| U
```

`PresaleV2` 负责收款、价格、额度和购买记录。`SugarPresaleVesting` 负责足额托管、登记、释放计算与领取；其构造函数部署独立的 `SugarPresaleReceipt`，后者只负责钱包中的凭证余额。购买交易内，付款、SUGAR 入库、登记和凭证铸造一起成功或一起回滚。

凭证名称为 **Sugar Presale Receipt**，符号 **pSUGAR**，18位精度。每1枚凭证对应尚未领取的1枚 SUGAR。凭证不能转账、授权转出或自行销毁，只有锁仓合约可以随购买铸造、随领取销毁。它是新增的凭证资产，不会增加真实 SUGAR 总量。用户可能需要按凭证地址手动导入钱包；ERC20 余额不保证钱包自动展示。

## 释放时间设置

| 参数 / 方法 | 含义 |
| --- | --- |
| `tgeTimestamp` | 领取最早时间下界，构造时固定，必须等于现有预售截止 `1796101200` |
| `cliffEndTimestamp` | 待定时为0；设置后为 cliff 结束，不能早于 TGE |
| `vestingEndTimestamp` | 待定时为0；设置后为全部释放时间，不能早于 cliff 结束 |
| `releaseScheduleConfigured()` | false 表示待定；设置成功后永久为 true |
| `setReleaseSchedule(cliffEnd,end)` | 仅 owner 可成功调用一次，同时设置并固定两个时间，精度为 Unix 秒 |

| 状态 | 购买与凭证 | 领取 |
| --- | --- | --- |
| 待定，两个日期均为0 | 购买窗口内正常购买、铸造 pSUGAR，不自动设置日期 | `vestedAmount`、`claimableAmount` 均为0；`claim()` 返回 `Release schedule not set`，即使已经超过预售截止也如此 |
| 已一次性设置 | 窗口内仍可购买，所有额度使用同一固定计划 | 按 cliff 和线性释放计算，领取时销毁等量凭证 |

管理员可在购买之前或之后、预售截止之前或之后设置，但只能成功设置一次；非法日期或未授权调用不会消耗这次机会。设置后不能改期、清空或重置，转移 owner 也不能重新设置。没有单独的 `freeze` 操作，购买及历史登记均不会自动固定尚未设置的时间。

设置后，cliff 结束至释放结束之间按秒线性计算；两者相等代表在该时刻全额解锁。将两者均设为 TGE 可实现预售结束时全部解锁。允许设置已过去但不早于 TGE 的日期，设置成功后按该计划累计的已解锁量会立即可领。`claimableAmount(wallet)` 是累计已解锁量减去已领取量；`claim()` 无需 Merkle proof 或凭证 approve，调用者只能领取自己的额度。

`ignition/parameters/presale-receipt.base.draft.json5` 是**未执行的参数草稿**，省略两个释放日期，部署 module 会将它们均传入0。以下日期仅展示此前6个纽约自然月 cliff、之后24个自然月释放的例子，**没有写入草稿，也不是当前默认释放计划**：

| 时间 | 纽约当地00:00 | Unix 秒 |
| --- | --- | --- |
| TGE / 预售截止 | 2026-12-01 EST | 1796101200 |
| cliff 结束，示例 | 2027-06-01 EDT | 1811822400 |
| 全部释放，示例 | 2029-06-01 EDT | 1874980800 |

最终释放日期尚未指定，开售不要求先确定这两个日期。之后使用下方 `set-release` 命令一次性设置。纽约日期换算复用 `scripts/prepareSugarV2Parameters.mjs` 的 `newYorkMidnight`，自动处理夏令时，并非按每月30天换算。

构造函数也兼容同时传入合法非零日期，此时从部署起即视为已设置且永久固定，不能再调用 `setReleaseSchedule`。若需要待定模式，请保持两个日期均为0或均省略；只传入一个非零日期会导致部署回滚。归档的 `SugarV2Module` 仍传入预设日期，部署结果因此从一开始就是已固定计划。

## 本地验证

```powershell
# 在 sugarContracts 仓库根目录运行
pnpm exec tsc --noEmit
pnpm run test:presale-receipt
pnpm exec hardhat test --build-profile production
```

`test/presaleReceipt.test.ts` 集中覆盖待定部署、权限与绑定、三币重复购买、未设置时跨过预售截止仍不能领取、一次性设置与错误日期回滚、设置前后购买、cliff/部分/全额领取、重复领取和失败回滚。已有 `test/sugarMigration.test.ts` 保留历史迁移的回归覆盖，并检查历史额度与新购买合并后的凭证销毁。这里的历史集成使用本地测试数据，不表示主网历史迁移已经准备完成。

本轮结果：production 全量 **131项通过**，其中凭证模块15项；TypeScript 检查与管理脚本语法检查通过。测试在本地模拟链运行，未发送主网或测试网交易。

## 后续部署与源码验证命令（本轮未执行）

草稿保留“释放时间待定”，仅需核对资产、管理员、第5期额度与预售截止。下列 module 只部署接收端及其凭证，不会调用已部署预售、新币的管理接口；参数只引用已有 SUGAR 地址。私钥与验证 key 继续使用项目本地环境变量。

```powershell
# 本地环境若已有可用 RPC，可省略临时覆盖
$env:BASE_RPC_URL = 'https://mainnet.base.org'
pnpm exec hardhat ignition deploy ignition/modules/PresaleReceiptVesting.ts --build-profile production --network base --parameters ignition/parameters/presale-receipt.base.draft.json5 --deployment-id sugar-presale-receipt-base-v1

$receiptDeployment = Get-Content ignition/deployments/sugar-presale-receipt-base-v1/deployed_addresses.json -Raw | ConvertFrom-Json
$vestingAddress = $receiptDeployment.'PresaleReceiptVestingModule#SugarPresaleVesting'
$receiptAddress = $receiptDeployment.'PresaleReceiptVestingModule#SugarPresaleReceipt'

pnpm exec hardhat ignition verify --network base sugar-presale-receipt-base-v1
# 凭证由锁仓合约内部 CREATE，单独验证其源码，构造参数为锁仓地址
pnpm exec hardhat verify --network base --contract contracts/SugarPresaleReceipt.sol:SugarPresaleReceipt $receiptAddress $vestingAddress
pnpm run manage:presale-receipt --network base --vesting $vestingAddress --action inspect
```

保留 Ignition 的原始构造参数和 deployment id；待定部署的两个释放构造参数为0，之后设置释放时间也不会改变源码验证所用的构造参数。Base Sepolia 使用 `--network baseSepolia`、测试网 SUGAR/管理员/额度/截止时间参数和独立 deployment id。不要使用主网草稿部署测试网接收端。

## 配置与启用顺序（本轮未执行）

现有主网预售为 `0x0606F5E7A1E5002e2eCA28d1dDb240ca7941CA27`，新币为 `0x535c8F06Ef496c6d95527Df7A154FDE5E128f7B8`。部署并验证接收端后，按以下顺序操作。预售的 `setVesting` 只能绑定一次，必须使用刚完成验证的正式接收端地址。

```powershell
# 1. 预售先指向接收端
pnpm run manage:fifth-round --network base --deployment-id sugar-fifth-round-base-v1 --action bind --vesting $vestingAddress
# 2. 接收端反向绑定预售；检查相同资产、额度、截止时间
pnpm run manage:presale-receipt --network base --vesting $vestingAddress --action bind-presale --presale 0x0606F5E7A1E5002e2eCA28d1dDb240ca7941CA27
# 3. 允许托管合约在 SUGAR 全局交易尚关闭时完成未来领取
pnpm run manage:presale-receipt --network base --vesting $vestingAddress --action authorize-claims
# 4. 核对 scheduleConfigured=false、两个释放日期为0，保持待定
pnpm run manage:presale-receipt --network base --vesting $vestingAddress --action inspect
# 5. 管理员准备开放销售时执行
pnpm run manage:fifth-round --network base --deployment-id sugar-fifth-round-base-v1 --action start
```

主网已有5,000万枚预售库存，随每次购买转入接收端，不需要再铸造或重复转入5,000万枚。`inspect` 显示真实资产、凭证、时间、是否已设置计划、双方绑定、库存与交易状态；应满足 `receiptSupply == outstanding` 且 `sugarBalance >= outstanding`。

## 后续一次性设置释放时间（本轮未执行）

管理员确定日期后执行下面的单次调用；无需暂停预售，也不需要重发凭证。日期只是例子，**调用成功后不可再次修改**。

```powershell
pnpm run manage:presale-receipt --network base --vesting $vestingAddress --action set-release --cliff-new-york 2027-06-01 --end-new-york 2029-06-01
pnpm run manage:presale-receipt --network base --vesting $vestingAddress --action inspect
```

成功后 `scheduleConfigured=true`，所有已登记以及之后登记的权益按该计划释放。管理脚本模拟调用后才发送交易；已经设置过的合约会在模拟阶段拒绝再次设置。

**可领取与可流通是两项控制。** 上述 `authorize-claims` 只授予接收端 SUGAR 转账权限，既不提前解锁，也不会开启所有持币人的交易。若希望已领取的真实 SUGAR 能自由转账，token owner 仍需在计划开放流通时调用真实 SUGAR 的 `enableTrading()`；该开关只能从关闭变为开启。本轮没有执行该操作。

## 前端接入与现有测试网限制

- 购买方法与 approve 对象不变：继续使用现有第5期 `PresaleV2`；三币支付后钱包新增 pSUGAR。
- 读取 `receiptToken()` 得到凭证地址，用 `balanceOf(wallet)` 显示未领取权益，凭证不能作为支付币。
- 领取页先读取 `releaseScheduleConfigured()`；false 时显示“释放时间待定”并禁用领取按钮，避免将0时间戳显示成1970年。true 时读取 `allocations(wallet)`、`claimedAmounts(wallet)`、`claimableAmount(wallet)` 和释放时间，调用接收端 `claim()`。
- ABI 已导出为 `docs/frontend/SugarPresaleReceipt.abi.json` 与 `docs/frontend/SugarPresaleVesting.abi.json`，本轮未修改前端仓库。

已部署的 Sepolia 预售 `0x732a4b249231C81C20778aA8065eD9e8ed37cd67` 永久绑定旧测试接收端 `PresaleVesting`，不会自动获得凭证功能。完整测试这套新流程需要另建测试网预售并绑定新接收端，使用新 deployment id；不能替换既有接收端。本轮仅完成本地验证，没有发送新测试网交易。

第5期可以在 `migration=0` 时独立运行。本接收端保留未来经授权迁移来源的登记接口，但当前 `SugarMigration` 仍依赖预售携带旧快照；不能直接把它接入未导入历史的主网独立第5期预售。前四期及手动预售名单、旧币兑换防重设计仍是后续迁移任务，本轮没有导入或重新分配其权益。
