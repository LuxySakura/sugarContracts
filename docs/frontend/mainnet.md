# 第5期 Base 主网部署记录

2026-10-22 已复用现有 SUGAR 和预售，部署分轮锁仓实现、UUPS 代理和 pSUGAR，完成双向绑定、领取转账授权及第五期开售。新增三份源码均通过 BaseScan 验证；6笔主网交易成功，35项链上状态与调用核对通过，确认区块为 `52928938`。原 SUGAR 和预售于2026-10-21部署并验证。

| 用途 | Base 主网地址 |
| --- | --- |
| 新 SUGAR / SugarCoinV2 | [0x535c8F06Ef496c6d95527Df7A154FDE5E128f7B8](https://basescan.org/address/0x535c8F06Ef496c6d95527Df7A154FDE5E128f7B8#code) |
| 第5期预售 / PresaleV2 | [0x0606F5E7A1E5002e2eCA28d1dDb240ca7941CA27](https://basescan.org/address/0x0606F5E7A1E5002e2eCA28d1dDb240ca7941CA27#code) |
| 分轮锁仓代理 / 前端领取入口 | [0x7B12194Ef281698B66b87e5B527Cc417BB90a241](https://basescan.org/address/0x7B12194Ef281698B66b87e5B527Cc417BB90a241#code) |
| pSUGAR / 钱包中的预售凭证 | [0x83E9757A79435E50e008D6909bfa07e247e7f830](https://basescan.org/address/0x83E9757A79435E50e008D6909bfa07e247e7f830#code) |
| 锁仓实现 / 不作为前端交互地址 | [0x54ff11Cb93Bee641F133b0D505c469c56dE7299f](https://basescan.org/address/0x54ff11Cb93Bee641F133b0D505c469c56dE7299f#code) |
| 管理员 / 2亿枚迁移储备保管钱包 | `0xE64eDE13945E1DfF11BE70B6657b5440BF3c4ADB` |
| USDT | `0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2` |
| USDC | `0x833589fCD6eDb6E08f4c7C32D4f71b54bda02913` |
| ETH/USD feed | `0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70` |

新币总量2.5亿枚，由新代币合约构造时一次性铸造，没有后续增发入口。第5期5,000万枚已转入预售库存；2亿枚迁移储备目前在管理钱包，尚未进入迁移托管合约。预售合约负责销售与购买记账。

固定价格$0.75；可购买至纽约2026年11月30日全天，纽约12月1日00:00 EST关闭，时间戳 `1796101200`（北京时间12月1日13:00）。

## 当前已开售，释放时间待定

区块 `52928938` 的 `isRoundOpen()` 和第5期 `isActive` 均为true，预售库存5,000万枚、已售0。预售和代理已相互绑定，代理的 SUGAR 转账授权为true，代币全局 `tradingEnabled` 仍为false。前端购买按钮动态读取链上开售状态、额度和用户所在网络。

购买时，货款 ETH/USDT/USDC 进入预售合约；对应真实 SUGAR 在同一交易中转入锁仓代理，登记第5轮权益并向买方铸造等量不可转让的 `pSUGAR`。pSUGAR 与 SUGAR 均为18位精度。钱包可通过导入 pSUGAR 地址显示余额，自动收录取决于钱包。

五轮 `roundSchedules(round)` 均为 `[0,0,0,false]`。此时可以购买凭证，`claimRound(5)` 会拒绝领取，`claimableAmount(wallet)` 为0。owner 日后可对每轮调用一次 `setRoundSchedule` 固定该轮时间；设置后的实际可领取量仍由释放时间与已领取记录决定。领取不需要对 pSUGAR approve；锁仓合约自动销毁对应凭证并发放真实 SUGAR。

正式接收端是固定地址的 UUPS 代理，前端使用**代理地址 + SugarPresaleVestingUpgradeable ABI**。不要调用实现地址。预售绑定已完成且不能换址；未来通过代理升级实现，见 [部署与升级说明](../round-vesting-deployment.md)。

`historicalSource` 保持零地址，前四轮锁仓额度均为0。本次没有导入旧买方或手动转账名单，也没有转移2亿枚迁移储备。旧币不会自动变成 pSUGAR。

## 前端与记录

- [主网地址配置](fifth-round.base.json) / [分轮系统同内容配置](round-vesting.base.json)：chainId 8453，`presaleMaxStage=5`，快照 `isOpen=true`。
- [预售 ABI](PresaleV2.abi.json)、[新币 ABI](SugarCoinV2.abi.json)。
- [凭证 ABI](SugarPresaleReceipt.abi.json)、[分轮锁仓 ABI](SugarPresaleVestingUpgradeable.abi.json)。
- [本次部署、绑定、开售报告及6笔交易](../reports/round-vesting-base-mainnet-20261022.json)；[原代币与预售部署报告](../reports/fifth-round-base-mainnet-20261021.json)。
- [本次源码验证日志](../reports/round-vesting-base-mainnet-source-verification-20261022.log)。
- 两组 Ignition 状态：`sugar-fifth-round-base-v1` 和 `sugar-round-vesting-base-v1`，均应保留以便验证和恢复。

前端交互：

| 功能 | 地址与方法 |
| --- | --- |
| ETH 购买 | 预售 `buyWithETH()`，附带 `value`，单位wei |
| USDT / USDC 购买 | 对对应稳定币调用 `approve(预售地址,amount)`，再调用预售 `buyWithUSDT(amount)` / `buyWithUSDC(amount)`，付款金额为6位精度 |
| 购买记录和进度 | 预售 `purchasedTokens(wallet)`、`rounds(5)`、`isRoundOpen()` |
| 钱包凭证余额 | pSUGAR `balanceOf(wallet)`，18位精度 |
| 第5轮权益和待领量 | 代理 `roundAllocations(5,wallet)`、`roundClaimed(5,wallet)`、`claimableForRound(5,wallet)` |
| 计划与领取 | 代理 `roundSchedules(5)`、`claimRound(5)` / `claim()`；当前显示“释放时间待定”并禁用领取 |

旧 Merkle 领取组件的 proof 接口不能直接用于本系统。链上绑定和开售已经完成，前端仍需接入这些地址与 ABI。主网没有发送付费购买测试；ETH 购买调用模拟成功，三币真实购买及领取/升级流程已在 Base Sepolia 验证。部署前本地17项相关测试和 TypeScript 检查通过。

原配置的 RPC 请求失败，本轮临时使用 Base 官方公共 RPC `https://mainnet.base.org` 完成操作，没有改写 `.env`。后续只读复查可指定该 RPC：

```powershell
# 在 sugarContracts 仓库根目录运行
pnpm run manage:fifth-round --network base --deployment-id sugar-fifth-round-base-v1 --action inspect --rpc https://mainnet.base.org
pnpm run manage:round-vesting --network base --vesting 0x7B12194Ef281698B66b87e5B527Cc417BB90a241 --action inspect --rpc https://mainnet.base.org
```

Base Sepolia 的地址和开售状态单独记录，见[测试网说明](README.md)。
