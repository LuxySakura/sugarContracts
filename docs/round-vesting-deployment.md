# 分轮锁仓、pSUGAR 与 UUPS 升级

当前入口为 `ignition/modules/RoundVesting.ts`。它部署逻辑实现、固定地址的 `SugarVestingProxy`，并在代理构造交易中执行 `initialize`，创建发行者为**代理地址**的 pSUGAR。预售、前端和真实 SUGAR 的转账权限均绑定代理地址。实现合约禁止被直接初始化。

```mermaid
flowchart LR
    P[第5期预售] -->|真实 SUGAR 入库 + 购买登记| V[固定地址：锁仓代理]
    H[历史迁移适配器：后续实现] -->|按地址与轮次结算并备资| V
    V --> I[可升级的锁仓实现]
    V --> R[pSUGAR：钱包显示未领取总额]
    V --> L[每轮独立额度、领取记录和计划]
    U[用户 claim / claimRound] --> V
    V -->|销毁对应凭证并发放已解锁 SUGAR| U
```

## 每轮的计划和领取

`roundAllocations(round,wallet)` 与 `roundClaimed(round,wallet)` 分别记录该轮额度和已领取量；`allocations(wallet)`、`claimedAmounts(wallet)` 为五轮汇总。每轮的计划是 `roundSchedules(round)`，包含：

- `lockStart`：统一锁定期开始时间。
- `releaseStart`：cliff 结束、线性释放开始时间。
- `releaseEnd`：全部释放完成时间。
- `configured`：该轮是否已设置计划。

每轮部署时均待定：可以登记并铸造凭证，不能领取该轮。owner 调用 `setRoundSchedule(round,lockStart,releaseStart,releaseEnd)` 一次性设置该轮；普通管理接口不能修改已设置计划。配置某一轮不影响其他轮。采用此规则延续此前确认的“一次设置后固定”；升级权限的影响见下文。

要求 `预售截止 <= lockStart <= releaseStart <= releaseEnd`。`tgeTimestamp` 保留为现有预售绑定要求的固定截止，不会因某轮锁定期开始较晚而改变。真实资产从购买或历史结算时就托管在代理中，`lockStart` 未到不代表可以转出。锁定期持续到 `releaseStart`；此后按秒线性释放。`releaseStart == releaseEnd` 表示该时刻全额解锁，避免零时长除法。允许配置已过去的合法日期，此时按计划累计的解锁量立即可领。

`claimRound(round)` 领取指定轮次：未设置时报 `Release schedule not set`。`claim()` 合并领取所有已有解锁量的轮次，跳过未设置的轮次，全部无可领取额度时报 `Nothing to claim`。每次领取销毁与发放量相同的 pSUGAR。一个钱包的凭证余额始终表示五轮尚未领取权益之和，前端通过分轮账本展示来源。

各历史轮额度上限5,000万，第5期上限由初始化参数决定；总额度自然不超过2亿加第5期额度。登记必须先有等量真实 SUGAR 备资，领取和凭证销毁失败会整笔回滚。应满足：

```text
pSUGAR.totalSupply == totalAllocated - totalClaimed
真实 SUGAR 在代理的余额 >= totalAllocated - totalClaimed
```

## 旧四轮与管理员手动预售如何进入账本

**旧预售发放的是旧 SUGAR，旧币不是这套系统的 pSUGAR。旧币余额不能证明购买轮次或付款性质，也不会自动生成新凭证。**

当前新合约提供 `registerHistorical(wallet,round,amount)`，仅允许绑定的历史适配器调用，不允许管理员或任意持币人直接生成额度。同一地址在同一历史轮只能完整登记一次；同地址跨轮分别记账。多笔手动或链上预售属于同一轮时，应先合并为一个已核实额度，登记后不能补写覆盖。

管理员转账的接收地址只有在核实为预售后才进入相应轮次，并非所有转账接收者都锁仓。普通旧币持有人的等额兑换仍走单独迁移路径，不应被登记成预售锁仓额度。

正式迁移仍需完成以下工作，目前尚未上线：

1. 根据固定区块的旧预售购买记录，整理地址、轮次、数量。
2. 管理员手动转账的预售需要补充地址、轮次、数量和对应交易／付款依据，排除重复记录、赠送、库存和管理员自有资产；与链上购买记录去重后合并。
3. 单独的历史迁移适配器负责固定快照、旧币持有权核实及销毁／锁入等结算，避免旧 SUGAR 与新 SUGAR 重复兑换。仅有名单和新币备资不能代替旧币防重结算。
4. 适配器将本次历史权益对应的新 SUGAR 转入代理，再按轮登记。代理才铸造等量 pSUGAR，后续按该轮计划领取。

绑定适配器需要它实现 `newToken()` 和 `vesting()`，分别对应真实新币和代理地址。`setHistoricalSource()` 只能绑定一次。第5期不依赖该适配器，`historicalSource=0` 时仍可独立购买。

现有归档 `SugarMigration` 使用历史总量而非四轮明细，且依赖预售的旧快照字段，**不能直接绑定到当前独立第5期方案**。旧币持仓无法直接证明已售额度。本轮未导入历史持仓或手动认购名单。

测试网的 `MockRoundHistoricalSource` **仅验证分轮登记和备资路径**，不核验旧币，也不执行旧币销毁；其数据全部是合成测试额度，禁止用作主网迁移来源。正式前端测试环境保持历史来源为零地址。

## 升级权限和数据保留

升级调用为代理上的 `upgradeToAndCall(newImplementation,data)`，仅当前 owner 可执行；所有权转移采用 `transferOwnership` + 新 owner 的 `acceptOwnership` 两步。pSUGAR 本身不可升级，发行／销毁者固定为代理，因此更换实现不改变凭证地址。

升级保留代理中的资产、五轮计划、用户额度、已领取数量及历史登记防重记录。升级只能在已有字段之后追加兼容状态，不得重排、删改字段类型或已有 struct 的布局。UUPS 检查目标是否兼容代理接口，**不自动保证业务逻辑与存储布局正确**。本地和测试网用追加字段的 `MockSugarVestingUpgrade` 验证状态保留、重复领取仍被拒绝及升级后继续领取。

普通设置接口禁止改期，但 owner 拥有升级权，技术上可通过新的实现改变包括释放规则在内的业务逻辑。因而这里的“设置后固定”不是对升级管理员的绝对限制。当前主网 owner 与现有 SUGAR、预售管理员相同，均为 `0xE64eDE13945E1DfF11BE70B6657b5440BF3c4ADB`；后续可通过两步所有权转移交由多签管理。初始化和布局约束依据 [OpenZeppelin 官方说明](https://docs.openzeppelin.com/upgrades-plugins/writing-upgradeable)。

## 本地测试和测试网执行

```powershell
# 在 sugarContracts 仓库根目录运行
pnpm exec tsc --noEmit
pnpm run test:round-vesting
pnpm exec hardhat test --build-profile production
$env:BASE_SEPOLIA_RPC_URL = 'https://sepolia.base.org'
pnpm run test:base-sepolia:round-vesting
```

本轮本地 production 全量144项通过，其中新增分轮升级模块13项，TypeScript 和脚本语法检查通过。测试集中在 `test/roundVesting.test.ts`。

2026-10-22 已完成 Base Sepolia 部署、**37项链上检查和全部相关源码验证**。短期演练完成 ETH/USDT/USDC 购买、四轮合成历史登记、部分领取、升级后状态保留、迟设第三轮计划、最终领取及防重复领取；最终凭证供应和未兑付义务均为0。长期前端环境保持开售，五轮均待定，管理员测试购买后剩余4,999枚；后续余额和开售状态以链上查询为准。同日已继续完成下方正式主网部署和开售。

测试网脚本只允许 chainId 84532，保存交易与阶段，重复执行会续跑，报告为 `docs/reports/round-vesting-base-sepolia-20261022-v1.json`。短期演练验证三币购买、模拟前四轮登记、分轮部分与全部领取、升级和防重；另建长期前端环境，额度5,000枚，纽约2027-01-23 00:00 EST截止，所有轮次计划待定。短期演练升级到测试实现，不应用作正式前端地址。

前端新地址由脚本输出至 `docs/frontend/round-vesting.base-sepolia.json`，不会覆盖此前测试环境的地址文件。ABI 为 `SugarPresaleVestingUpgradeable.abi.json` 和 `SugarPresaleReceipt.abi.json`。前端使用配置中的 `vesting` 代理地址、读取每轮 `configured` 状态并显示“释放时间待定”。三币支付继续使用 `PresaleV2` ABI，USDT/USDC 的 approve 目标为新预售地址。当前代币的全局 `tradingEnabled` 仍独立控制真实币流通，领取授权不等于自动开放交易。

## 主网执行记录与复现命令（已完成）

2026-10-22 已使用 `ignition/parameters/round-vesting.base.json5` 和部署ID `sugar-round-vesting-base-v1` 完成正式部署，复用主网 SUGAR 和预售。第5期5,000万枚、$0.75，截止纽约2026年12月1日00:00 EST（11月30日全天可购买），时间戳 `1796101200`。五轮计划均待定，历史来源为零地址。

| 用途 | Base 主网地址 |
| --- | --- |
| 锁仓代理 / 正式交互入口 | `0x7B12194Ef281698B66b87e5B527Cc417BB90a241` |
| 当前实现 | `0x54ff11Cb93Bee641F133b0D505c469c56dE7299f` |
| pSUGAR 凭证 | `0x83E9757A79435E50e008D6909bfa07e247e7f830` |

6笔交易全部成功，实现、代理、凭证源码均通过 BaseScan 验证，区块 `52928938` 的35项核对通过。预售库存5,000万枚、已售0，代理已获 SUGAR 领取转账授权，全局交易仍关闭。主网 ETH 购买仅作调用模拟，没有发送付费购买；三币实际购买与领取、升级在测试网完成验证。

[主网前端说明与全部地址](frontend/mainnet.md)、[机器可读配置](frontend/round-vesting.base.json)、[交易及状态报告](reports/round-vesting-base-mainnet-20261022.json)、[源码验证日志](reports/round-vesting-base-mainnet-source-verification-20261022.log)。以下保留实际执行命令用于追溯；后续查看状态使用 `inspect`，已有的一次性绑定已完成。

```powershell
$env:BASE_RPC_URL = 'https://mainnet.base.org'
# 本次费率上限，单位wei；后续新部署应按当时网络费率评估，默认可不设置。
$env:BASE_IGNITION_MAX_FEE_PER_GAS = '7000000'
$env:BASE_IGNITION_MAX_PRIORITY_FEE_PER_GAS = '1000000'
pnpm exec hardhat ignition deploy ignition/modules/RoundVesting.ts --build-profile production --network base --parameters ignition/parameters/round-vesting.base.json5 --deployment-id sugar-round-vesting-base-v1
$roundDeployment = Get-Content ignition/deployments/sugar-round-vesting-base-v1/deployed_addresses.json -Raw | ConvertFrom-Json
$vestingProxy = $roundDeployment.'RoundVestingModule#Vesting'
$receiptAddress = $roundDeployment.'RoundVestingModule#SugarPresaleReceipt'
pnpm exec hardhat ignition verify --network base sugar-round-vesting-base-v1
pnpm exec hardhat verify --network base --contract contracts/SugarPresaleReceipt.sol:SugarPresaleReceipt $receiptAddress $vestingProxy
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action inspect
```

部署入口只创建代理及其实现和凭证。随后已按顺序执行以下 owner 操作：

```powershell
pnpm run manage:fifth-round --network base --deployment-id sugar-fifth-round-base-v1 --action bind --vesting $vestingProxy
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action bind-presale --presale 0x0606F5E7A1E5002e2eCA28d1dDb240ca7941CA27
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action authorize-claims
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action inspect
pnpm run manage:fifth-round --network base --deployment-id sugar-fifth-round-base-v1 --action start
pnpm run export:base:round-vesting --rpc https://mainnet.base.org
```

预售只能首次绑定一次，已绑定代理地址。升级只更换代理背后的实现，不更换预售绑定。此次没有绑定历史来源、导入历史额度、转移迁移储备或设置释放计划。导出脚本仅通过只读RPC核对本次部署所要求的开售与待定状态，并写出地址、ABI和报告，不签署交易。

计划日后确定时，按轮设置；以下日期仅为示例，不代表最终决定：

```powershell
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action set-round --round 5 --lock-new-york 2026-12-01 --release-new-york 2027-06-01 --end-new-york 2029-06-01
```

未来升级先实现和审阅兼容的新版本，部署其实现，验证源码后调用代理。不要重新运行初始化函数：

```powershell
# $newImplementation 为已部署且审阅过的正式新实现地址，非代理地址
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action upgrade --implementation $newImplementation --data 0x
pnpm run manage:round-vesting --network base --vesting $vestingProxy --action inspect
```

`manage` 模拟业务调用后发送交易，不包含额外文件哈希或发布门禁。
