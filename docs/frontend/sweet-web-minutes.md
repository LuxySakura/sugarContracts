# Sweet RWA 网页分钟版联调

Base Sepolia · 84532 · [网页配置](sweet-web-minutes.base-sepolia.json) · [用户端 ABI](sweet-web-minutes.abi.json) · [部署记录](../reports/sweet-web-minutes-84532.json)

2026-12-12 在区块 70783430 用公开 RPC 复核了 15 笔交易和 12 个合约地址。原第五轮开放，TGE 和分红尚未开启。持续预售合约已部署，等待 TGE。仅用于 Base Sepolia 模拟资产联调，原标准版、秒级版和主网均保持不变。

| 用途 | 网页配置键 | 地址 |
|---|---|---|
| 测试 USDC | usdc | [0x4cfe81281098D4b36BCE605eC65D4c41F14701dA](https://sepolia.basescan.org/address/0x4cfe81281098D4b36BCE605eC65D4c41F14701dA) |
| 第五轮 | presale | [0x78ABB9C675fc71338FAa8AB7D5EE5CF5573bc9AA](https://sepolia.basescan.org/address/0x78ABB9C675fc71338FAa8AB7D5EE5CF5573bc9AA) |
| pSUGAR | receipt | [0x77Fa756Bf3757e95d39D06FFe278a4628D43f937](https://sepolia.basescan.org/address/0x77Fa756Bf3757e95d39D06FFe278a4628D43f937) |
| TGE 后持续预售 | rollingSale | [0x07aaAE50fD13B69eCb4E60777Dce4aC7608fC310](https://sepolia.basescan.org/address/0x07aaAE50fD13B69eCb4E60777Dce4aC7608fC310) |
| TGE 后新购 pSUGAR | rollingReceipt | [0x14c0FAadCA42AE4A4CF015251bE13c3940DF99E7](https://sepolia.basescan.org/address/0x14c0FAadCA42AE4A4CF015251bE13c3940DF99E7) |
| SUGAR | token | [0x86f7841F1FD7B8618E9bEd99baFB5aB97008647D](https://sepolia.basescan.org/address/0x86f7841F1FD7B8618E9bEd99baFB5aB97008647D) |
| Lock & Vesting 代理 | vesting | [0xB7c5676CB0593b105CCdf9ca286B299a73985d18](https://sepolia.basescan.org/address/0xB7c5676CB0593b105CCdf9ca286B299a73985d18) |
| 质押 | pool | [0x86E64FA6270832568dd1fd1fb488D71beb695D57](https://sepolia.basescan.org/address/0x86E64FA6270832568dd1fd1fb488D71beb695D57) |
| 分红 | distributor | [0xb885BE8B2d2a04a8A0b5d274E04c63AAF3cd6919](https://sepolia.basescan.org/address/0xb885BE8B2d2a04a8A0b5d274E04c63AAF3cd6919) |

## 推荐走一遍的流程

1. 在 test 分支的 [我的资产](http://127.0.0.1:3127/zh-TW/portfolio) 连接独立测试钱包，选择 Base Sepolia 并准备少量测试 ETH 支付 Gas。点击「领取 75 测试 USDC」，到账后在第五轮输入 75 USDC，依次确认授权和购买。按 0.75 USDC 单价应得到 100 pSUGAR，TGE 前没有可领取的 SUGAR。模拟 USDC 为 6 位小数，SUGAR 与两种不可转让的 pSUGAR 均为 18 位。推荐用测试 USDC，模拟 ETH 报价超过 1 小时会失效。
2. **买好并确认要开始后，管理员才执行 webLaunch。** 该操作先永久关闭原第五轮，再确认一次性 TGE。两笔交易之间会短暂停售。TGE 前的份额统一从 TGE 起算，通过原代理的 `claimableAmount(钱包)` 和 `claim()` 领取。
3. TGE 确认后，在同一购买卡片再次购买。网页自动转到 `rollingSale`，原授权不通用。若签名期间切换阶段，请核对新报价后重新授权。每笔从成交区块起算，在「TGE 后新购 · 逐笔领取」查看并领取。界面第 1 笔对应合约 `claim(0)`，后续依次递增。两种凭证分开记录，领取时均按 1:1 兑换同一枚 SUGAR。
4. 新购份额从测试财库转入合约托管，不增发。财库初始授权 100,000 SUGAR。可售量取授权余额、财库余额和第五轮剩余额度中的最小值。财库不能自购。管理员可用 `setEnabled(false)` 暂停、`setEnabled(true)` 恢复新购，暂停不影响已购份额领取。
5. 领取后可在[质押页](http://127.0.0.1:3127/zh-TW/portfolio#staking)授权和锁定 SUGAR。分红在 TGE 后由管理员另行用 webOpen 开启，首期以实际交易区块为准。每 4 分钟为一期，发放还需入金、复核和发布。管理密钥只保留在后台。

```powershell
# 两项均是以后由测试管理员执行的写入操作。当前保持待启动。
node scripts/sweetBaseSepolia.mjs webLaunch
node scripts/sweetBaseSepolia.mjs webOpen
```

| 从 TGE 或单笔新购成交起算 | 购买 100 枚的预期结果 |
|---|---|
| 0 至 2 分钟 | 尚不可领，第 2 分钟整开始线性释放 |
| 4 分钟 | 累计解锁 25 枚 |
| 6 分钟 | 累计解锁 50 枚。可先领 50 枚再质押其中的 40 枚 |
| 质押交易后 3 分钟 | 允许取回。留在池内仍计双池，取回后转为直持 |
| 10 分钟 | 累计解锁 100 枚，可领剩余部分。已领取金额从可领额中扣除 |

## 四分钟分红接入

- 用 `firstDay()`、`nextStart()`、`nextEnd()` 定位账期。用当前期起点加 30、90、150、210 秒作为建议采样点，取各点到达时的首个区块。每个钱包在相同四个区块上读直持、未领预售和未退出质押，按各池最低数计分。采样由链下服务完成，合约不会自行唤醒。未领取预售与 pSUGAR 只计一次。排除系统和配额账户。
- 用 [webRehearsalPoints](../../config/beneficiaryPoints.ts) 汇总四个样本。持续预售启用后，四个样本都传入 `rolling: {allocated, claimed, receipt}`，分别取自新合约的 `allocations`、`claimedAmounts` 和新凭证的 `balanceOf`，未购买时填零。两套凭证各自校验，未领份额相加后分别计算双池最低值。财务通过 `deposit(starts, amount)` 入金或直接转入模拟 USDC 后调用 `recordTransfer(starts, amount)`。以 `cashHeld(starts)` 的实收金额为准。
- 后台用 [buildWebRehearsalSettlement](../../config/quarterlySettlement.ts) 构建所有钱包的证明。参数使用链 ID 84532、当前分红地址、测试 USDC、精度 6、实际 TGE、firstDay、起止秒、测试披露凭据与实收金额。基础池 30%，奖励池 70%。期末财务 `approveSettlement`，独立发布人 `publish`。账期必须按顺序发布，空期也需要结算，所以建议在测试时再开启。管理写入接口见合约编译产物，用户端 ABI 只提供前端所需方法。
- 官网按钱包提供该期 `basePoints`、`rewardPoints` 和 `proof`。用户执行 `claim(starts, basePoints, rewardPoints, proof)`。用 `paid(starts, 钱包)` 和 `disclosure(starts)` 核对实付。请勿套用旧的 bytes32 账期或按小时结算接口。

## 接入范围

官网 test 分支的分钟版已接入预售、两种领取、质押和[分红](http://127.0.0.1:3127/zh-TW/dividends)。旧版测试记录保留原入口，不自动迁移。浏览器钱包签名及 Base Sepolia 分钟版 TGE 后流程尚未执行。

从 sugarContracts 根目录运行 `node scripts/testWebRollingLocal.mjs` 可在本地 Hardhat 模拟链上复现一笔 TGE 前购买、两笔 TGE 后购买和合计 300 枚的领取。需要已编译的合约和同级 sugarcoin-test 项目，不写测试网。

本地已验证 2、6、10 分钟的解锁边界，质押到期与提前取回拦截，连续两个账期、双钱包证明和四个分窗分别取最低值。部署后核对可在尚未启动、测试账户尚无持仓时单独运行 `node scripts/sweetBaseSepolia.mjs webCheck`，只做链上读取并刷新本地验收记录。
