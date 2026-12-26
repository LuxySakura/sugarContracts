# Base Sepolia：分轮锁仓与 pSUGAR 前端接入

本环境与此前 `fifth-round.base-sepolia.json` 分开，使用 [新地址配置](round-vesting.base-sepolia.json)。额度5,000枚，价格$0.75，纽约2027-01-23 00:00 EST截止（UTC 05:00，北京时间13:00），chainId为84532。

2026-10-22 已完成部署和源码验证，当前保持开售；管理员联调购买1枚 pSUGAR 后初始剩余额度4,999枚。独立短期环境37项链上检查通过，本地 production 回归144项通过。所有真实历史买方仍未导入。

| 用途 | Base Sepolia 地址 |
| --- | --- |
| 新 SUGAR | [0xBf9a1Fe9950FE85fA6FE25B5C156d399Cf3e0Cde](https://sepolia.basescan.org/address/0xBf9a1Fe9950FE85fA6FE25B5C156d399Cf3e0Cde) |
| 第5期预售 | [0x55671c41CD4C1f1DbBbD65c8D927B08eBdbcbd49](https://sepolia.basescan.org/address/0x55671c41CD4C1f1DbBbD65c8D927B08eBdbcbd49) |
| 锁仓代理 | [0x386c1161d82F16632375232A1E890814f4D171a0](https://sepolia.basescan.org/address/0x386c1161d82F16632375232A1E890814f4D171a0) |
| pSUGAR 凭证 | [0x01f986ECbBd96F3184AC786373108468cF3Fc3F6](https://sepolia.basescan.org/address/0x01f986ECbBd96F3184AC786373108468cF3Fc3F6) |

购买使用配置的 `presale` 和 [PresaleV2 ABI](PresaleV2.abi.json)；领取使用配置的 **`vesting` 代理地址**和 [分轮实现 ABI](SugarPresaleVestingUpgradeable.abi.json)，不能把 `implementation` 当作交互地址。钱包凭证为 `receipt` 和 [pSUGAR ABI](SugarPresaleReceipt.abi.json)。

| 前端内容 | 链上读取 |
| --- | --- |
| 是否允许购买 | 预售 `isRoundOpen()`，与释放计划是否设置无关 |
| 第5期进度 | 预售 `rounds(5)`、`roundWindows(5)` |
| 钱包未领取权益总量 | pSUGAR `balanceOf(wallet)` |
| 每轮购买／历史额度 | 代理 `roundAllocations(round,wallet)` |
| 每轮已领取量 | 代理 `roundClaimed(round,wallet)` |
| 每轮释放计划 | 代理 `roundSchedules(round)`，依次返回 lockStart/releaseStart/releaseEnd/configured |
| 每轮可领取量 | 代理 `claimableForRound(round,wallet)` |
| 所有轮次当前可领取总量 | 代理 `claimableAmount(wallet)` |

`configured=false` 的轮次显示“释放时间待定”，不把0时间戳显示成1970年，不影响购买或其他轮次领取。领取按钮只有可领取量大于0时启用；`claimRound(round)` 领取单轮，`claim()` 汇总所有可领取轮次。没有 Merkle proof 参数，也不需要对 pSUGAR approve。用户不能转让凭证，领取后等量销毁凭证，发放真实 SUGAR；钱包可能需要按凭证地址手动导入资产。

USDT/USDC 均为6位精度测试 mock，approve 对象是新预售，ETH 使用 payable 购买。测试管理员已备有稳定币。其他测试钱包还需要 Base Sepolia ETH，并可通过原测试币脚本领取稳定币；新旧环境共用同一组支付 mock：

```powershell
pnpm run faucet:fifth-round 0xYOUR_TEST_WALLET 10000
```

这套长期环境的五轮计划均待定，历史来源为零地址，没有导入真实旧买方。可立即测试购买和钱包凭证；完整的释放、升级及后续领取已由独立短期演练环境验证，详情见 [部署与历史数据说明](../round-vesting-deployment.md) 和 [交易报告](../reports/round-vesting-base-sepolia-20261022-v1.json)。

真实 SUGAR 的 `tradingEnabled` 是另一个全局开关。代理有领取转账权限，但这不等于用户领到后自动可以互相转账；开放流通仍由真实代币 owner 决定。本次测试未修改前端仓库或操作主网。
