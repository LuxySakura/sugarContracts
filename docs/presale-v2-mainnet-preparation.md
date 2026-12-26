# 归档：旧代币方案的第五期主网准备

该方案已归档。后续第五期改用新代币，见[第5期部署说明](fifth-round-deployment.md)。下文记录旧币方案的固定区块、核对结果和备资条件。

独立版本已通过本地 production 配置 **91 项回归（本模块 37 项）** 和 Base Sepolia **60 项真实链上检查**，六个测试合约源码已验证。主网参数、固定区块名单及操作命令已准备，**没有发送主网部署、授权、备资、启用或其他写交易**。

旧预售无须暂停。独立部署不依赖旧管理员签名，实际备资仍需由资产持有人授权。

## 权限与备资核对

2026-10-21 在 Base 主网区块 52893592 核对合约状态，在区块 52893848 核对供应和备资条件。逐钱包余额仅保留在本地。

| 项目 | 结果 |
| --- | --- |
| 原预售地址 | 0x512C748222Adc10F251655a16812199D44938a2a |
| 新预售管理员权限 | 持有 SUGAR 的 DEFAULT_ADMIN_ROLE 和 TRANSFER_ROLE |
| 原预售管理权 | 新管理员无权操作原预售或提取其库存 |
| 旧预售活动期 | 第三期仍 active，不影响新方案部署 |
| 主网 SUGAR 当前总供应 | **200,000,000** |
| 现有 SUGAR 是否有对外 mint | **没有**；构造时一次铸造，token admin 不能增发 |
| SUGAR paused / tradingEnabled | false / false |

新合约管理权与备资权限分开核对。部署前确认管理员或多签配置，备资时再检查授权、可用余额和交易费用。

部署本身不要求先持有 5,000 万枚；当前通过验证的代码在 `startRound(5,...)` 时要求库存覆盖剩余额度。可先部署，再备资开售。改成分批库存销售是另一项行为变更，需要重新验证，本轮没有改变该规则。

重新部署一个代币会产生新的资产地址，不能为原 SUGAR 地址增发。本轮继续使用现有主网 SUGAR，没有部署替代代币。2.5 亿只是预售累计统计上限，不能视为增加供应；若计划同时托管 2.5 亿未领取权益，现有 2 亿总供应不够。当前快照历史仅 37.827503384125，独立第五期 5,000 万可以从现有供应中备资。

## 固定区块核对

主网固定截止区块：**52891603**，来源旧预售，chainId 8453。四期已售分别为 `[37.827503384125, 0, 0, 0]` SUGAR。

通过 Base Blockscout 日志识别买方，再用 Base RPC 在截止区块逐地址核对 `purchasedTokens`。合计与该区块的销售总量一致，截止后的成交不计入快照。买方地址、购买金额、钱包余额、来源日志和完整快照仅在本地保存。

钱包余额不能证明历史资产已进入统一锁仓。保留在原钱包的已交付资产应计入已结算数，避免重复发放。重新锁仓需买方同意并实际迁入资产。

导出时 `alreadyClaimed` 保持为 `null`。登记前应核对既有领取权、实际交付记录和重锁意愿，再确定结算数量及迁入路径。

## 生产参数

| 参数 | 值 |
| --- | --- |
| 网络 | Base，8453 |
| SUGAR | 0x17e0a4b5a62c0ff8fef8f09c4d0f18574c7ad22d |
| USDT | 0xfde4c96c8593536e31f229ea8f37b2ada2699bb2 |
| USDC | 0x833589fcd6edb6e08f4c7c32d4f71b54bda02913 |
| ETH/USD feed | 0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70 |
| 价格 / 第五期上限 | $0.75 / 50,000,000 SUGAR |
| 第五期开始 | 纽约 2026-06-21 00:00 EDT，1782014400 |
| 第五期结束 / TGE | 纽约 2027-01-23 00:00 EST，1800680400 |
| cliff 结束 | 纽约 2027-07-23 00:00 EDT，1816315200 |
| 全部释放 | 纽约 2029-07-23 00:00 EDT，1879473600 |

本次查询 USDT/USDC 均为 6 位精度，feed 为 8 位；该读取区块 feed 年龄 980 秒，小于配置 3600 秒。正式开售时需使用当时有效报价。生产时间没有被测试网短周期覆盖。

## 后续执行命令

以下命令仅用于追溯旧方案，本轮未在主网执行。示例中的 `config/generated/presale-v2-base.buyers.json` 表示本地核验过的完整地址数组，运行时替换为实际的私有文件路径。

```powershell
# 在 sugarContracts 仓库根目录运行

# 已有完整地址数组，避免公共 RPC 的历史日志限制。
pnpm run export:presale-snapshot -- --network base --presale 0x512C748222Adc10F251655a16812199D44938a2a --block 52891603 --buyers config/generated/presale-v2-base.buyers.json --rpc https://mainnet.base.org --out config/generated/presale-v2-base.snapshot.json

# 主网部署与源码验证，deployment id: presale-v2-independent-base-v1。
pnpm run deploy:base:presale-v2
pnpm run verify:base:presale-v2

Get-Content ignition/deployments/presale-v2-independent-base-v1/deployed_addresses.json

pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action inspect
```

`ignition/parameters/presale-v2.base.json5` 已填写该固定区块及四期已售数量。导出不会自动赋予已结算数；先审阅并填写快照文件每条 alreadyClaimed，再执行：

```powershell
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action register --snapshot config/generated/presale-v2-base.snapshot.json
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action seal

# 完成相应历史资产的实际迁入后，导入；用户已自行迁入的地址自动跳过。
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action import --snapshot config/generated/presale-v2-base.snapshot.json
pnpm run manage:presale-v2 -- --network base --deployment-id presale-v2-independent-base-v1 --action close
```

另由 token admin 授予 NEW_VESTING 转账角色，由拟供资钱包实际转入第五期 50m 库存，由新预售 owner 调用 `startRound(5, 750000000000000000)`。再用普通钱包做三币小额购买，核对入库和额度，接入新地址与 ABI 后开放前端按钮。历史迁移可以与第五期销售并行，全部须在 TGE 前完成。

详细签名角色、用户 approve/migrate、资金约束、暂停与前端接口见 [部署与迁移说明](presale-v2-deployment.md)。旧预售仍可被直接调用，前端切换不能将其关闭；这不再是新部署的前置条件。
