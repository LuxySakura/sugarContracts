# 第5期前端联调：Base Sepolia

**2026-12-12 网页分钟版**　请使用[独立接入说明](sweet-web-minutes.md)、[地址及计时参数](sweet-web-minutes.base-sepolia.json)和[用户端 ABI](sweet-web-minutes.abi.json)。下文保留旧测试实例的记录。

本文保留原测试环境。分轮锁仓、UUPS 与钱包凭证请使用 [新的接入说明](round-vesting.md)，其地址文件与这里独立，不要混用。

测试额度5,000枚，固定价格$0.75，截止纽约 **2027-01-23 00:00 EST**（UTC 05:00，北京时间13:00），截止时刻不包含在购买窗口中。网络 chainId 为 **84532**。此文记录原测试网购买联调，主网部署状态另见 [主网接入记录](mainnet.md)。

已完成部署、源码验证和19项链上检查，ETH/USDT/USDC 实际购买均通过，当前保持开售。该次演练时本地 production 配置116项回归通过。

[前端地址配置](fifth-round.base-sepolia.json) 包含全部实际地址与时间；ABI：[预售](PresaleV2.abi.json)、[新 SUGAR](SugarCoinV2.abi.json)、[测试稳定币](MockERC20.abi.json)、[测试接收端](PresaleVesting.abi.json)。[详细交易报告](../reports/fifth-round-base-sepolia-20261021.json)。

| 用途 | Base Sepolia 地址 |
| --- | --- |
| 第5期预售 | `0x732a4b249231C81C20778aA8065eD9e8ed37cd67` |
| 新 SUGAR | `0xD2FF732f04AeCcab1Ab6Ac141A938b1a7de740f3` |
| 测试 USDT | `0x9bABBf9a1a2FF72a5F1f74A63386bd9BA1bDC069` |
| 测试 USDC | `0x2F51a0C15AfEAeC939376F7fbD853F788F84ce3F` |
| 测试接收端 | `0x9428BF0dbA13714024be6c64DCac9Fa6Ae562c4e` |

19项检查后的初始剩余额度为4,997.967263664枚，后续以链上数据为准。

## 前端需替换的配置

以下位置对应当时的 `sugarcoin` 前端仓库，供复核历史联调配置时参考。

| 位置 | 测试网改动 |
| --- | --- |
| `config/index.ts` 的 `CONTRACTS.presaleContractAddress` | 使用 JSON 中的 `presale` |
| `CONTRACTS.presaleMaxStage` | 改为5 |
| `SUPPORTED_TOKENS` 的 USDT / USDC | 使用 JSON 的测试币地址，均为6位精度 |
| `TOKEN_CONFIG.address` / `chainId` | 新 SUGAR 地址 / 84532 |
| `context/AppKitProvider.tsx` 的 `defaultNetwork` | 测试环境使用 `baseSepolia` |
| `components/ui/PresaleCard.tsx` 中 public client 的 `chain: base` | 测试环境使用 `baseSepolia` |
| 同组件写交易、监听回执中的 `chainId: 8453` | 测试环境使用84532 |
| 第5期额度 / 进度分母 | 使用链上 `rounds(5).cap`，本次为5,000，不能沿用5,000万 |

现有 `buyWithETH()`、`buyWithUSDT(amount)`、`buyWithUSDC(amount)`、`getTokensAmountPerETH()` 等方法保持兼容。USDT/USDC 必须先对**新预售地址** approve。ETH 支付走 payable 调用，不需要对 WETH approve。

购买后的 SUGAR 在测试接收合约中，买方钱包余额不会立即增加。用 `purchasedTokens(wallet)` 或测试接收合约 `allocations(wallet)` 显示购买权益。该部署不导入历史销售，预售 `totalTokensSold()` 只统计本次第5期成交。

测试接收端使用已有 `PresaleVesting` 作为集成 fixture，不会发放钱包凭证。2026-10-22 新实现的 [pSUGAR 凭证与可配置释放](../presale-receipt-vesting.md) 尚未部署到测试网，现有预售的一次性接收端绑定不能替换；新流程需另建测试预售。当前前端旧的 Merkle 领取组件不能仅替换地址就直接使用本接收端。

## 测试币

本次使用的 USDT/USDC 都是测试 mock，可公开调用 `mint(address,uint256)`。配置的测试管理员 `0x8A631f184b529f5E575450FE3c5371E8E4513850` 已备有两种测试稳定币。其他联调钱包可以执行：

```powershell
# 在 sugarContracts 仓库根目录运行
pnpm run faucet:fifth-round 0xYOUR_TEST_WALLET 10000
```

该命令为指定地址各发放10,000枚测试 USDT/USDC，由本地 `.env` 的 `SEPOLIA_PRIVATE_KEY` 支付测试网 gas。钱包还需要 Base Sepolia ETH 支付自己的交易费用；这些测试币不是真实主网资产。

## 验证与重复执行

```powershell
pnpm run manage:fifth-round --network baseSepolia --deployment-id sugar-fifth-round-base-sepolia-v1 --action inspect
pnpm run test:base-sepolia:fifth-round
```

验证脚本支持按已保存交易继续，已完成的购买不会重新执行。测试交易会消耗少量5,000枚额度，`isRoundOpen()` 和 `rounds(5)` 是前端实时状态来源。
