> 历史记录：这是需要暂停旧预售的旧实现演练，不适用于当前独立第五期版本。当前结果见 [独立版报告](presale-v2-base-sepolia-rehearsal.md)。

# Base Sepolia 统一预售链上演练

状态：**全部通过**。2026-10-21 北京时间 16:39:51 完成，43 项演练检查通过，三名用户已完成部分与到期领取。最终未领取义务及锁仓余额均为 0。另已完成部署权限和 TGE 后停购检查。

本次使用 Base Sepolia（84532）的真实交易、原样部署的 `PresaleV2` / `PresaleVesting`，以及隔离的测试稳定币、带主网同类流通限制的测试 SUGAR 和原四期预售实例。ETH 报价来自 Base Sepolia Chainlink ETH/USD feed。测试资产不是主网资产；本轮不修改生产纽约时间表。

## 已部署地址

全部六个合约已完成 BaseScan 源码验证。

| 合约 | BaseScan |
| --- | --- |
| PresaleV2 | [0x6459aa27A39B3B8FDa50b393833e3D2239a0c73a](https://sepolia.basescan.org/address/0x6459aa27A39B3B8FDa50b393833e3D2239a0c73a#code) |
| 统一 PresaleVesting | [0xDC513c84c53C9A5834DF591845c1E261AAbEc708](https://sepolia.basescan.org/address/0xDC513c84c53C9A5834DF591845c1E261AAbEc708#code) |
| 旧四期实例 | [0x6c28bd50E90D3584498fCC7eDA2c7b9B9F0aCF1F](https://sepolia.basescan.org/address/0x6c28bd50E90D3584498fCC7eDA2c7b9B9F0aCF1F#code) |
| 测试 SUGAR | [0x9461B7eda0e4D2c40E2De26A21A95C9276C33DDC](https://sepolia.basescan.org/address/0x9461B7eda0e4D2c40E2De26A21A95C9276C33DDC#code) |
| 测试 USDT | [0xA86423a1DC208b0bA938Ae9325037507f85f8292](https://sepolia.basescan.org/address/0xA86423a1DC208b0bA938Ae9325037507f85f8292#code) |
| 测试 USDC | [0x423B2906E39Bc8EAa555D2ebFb314127d448E332](https://sepolia.basescan.org/address/0x423B2906E39Bc8EAa555D2ebFb314127d448E332#code) |

ETH/USD feed：`0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1`。部署和管理钱包：`0x8A631f184b529f5E575450FE3c5371E8E4513850`。

## 场景与金额

先在原四期实例逐期生成真实交易：第 1 期 A 买 125、第 2 期 B 买 50、第 3 期 C 买 100、第 4 期 A 买 75，合计 350 SUGAR，然后暂停旧预售并收回未售库存。

| 买方 | 历史原始量 | 已结算量 | 本次实际迁入 | 第五期支付 | 第五期新增量 |
| --- | --- | --- | --- | --- | --- |
| A | 200 | 40 | 160，转入后由管理钱包导入 | 0.00001 ETH | 0.032753558666666666 |
| B | 50 | 0 | 50，approve 后自行迁入 | 75 测试 USDT | 100 |
| C | 100 | 100 | 0，登记为全部已结算 | 75 测试 USDC | 100 |

历史导入后，`totalLegacyAllocated = 350`，`totalClaimed = 140`，实际锁仓资产和未领取义务均为 210。第五期购买后统一原始额度为 `550.032753558666666666`，尚未领取义务与锁仓资产均为 `410.032753558666666666`。

## 已确认的关键交易

- [A 部分历史资产迁入](https://sepolia.basescan.org/tx/0x1e09c287ed252ef7de5a7a1f7f93497a1e19d82bafe37c5c7137aee6e8036dce)
- [A 部分已结算及 C 全部已结算的批量导入](https://sepolia.basescan.org/tx/0xea8e8fedaf1258f782c43225421ec061dff7254667293d9a2bc5349dc70ea201)
- [B 用户钱包授权迁入](https://sepolia.basescan.org/tx/0x66c0cc6a761462c3a8ac6740024b1263d671e8da61a37db90f649e1289ce3903)
- [第五期 ETH 购买](https://sepolia.basescan.org/tx/0x4b03ad9a70834dfec76e5cafb9ef6b89b053c59d1dd829d5ec8fdb577073ca55)
- [第五期 USDT 购买](https://sepolia.basescan.org/tx/0x25ae802412eed94e81de83fad0dcc8fa0668fd477b83f5ea3812b378f3d92db2)
- [第五期 USDC 购买](https://sepolia.basescan.org/tx/0x5887033819c810461184199d7b3f0b878fd1cbbf93fcd035558b39e93f6a2fb9)
- [A 历史与新购买统一部分领取](https://sepolia.basescan.org/tx/0x20b20fe8709c95d907c49a4e5e9cba9f23e4c8f9cd4b97a01ff6529d40f4b863)
- [B 历史与新购买统一部分领取](https://sepolia.basescan.org/tx/0x4d137ab6d0b36e625ea03f35d97c71701c73ee39eac303a734d3f92dfbaf7c1f)
- [C 历史全部结算后，第五期仍正常部分领取](https://sepolia.basescan.org/tx/0xdcec1f84d3b25018d336884af32e96f5789ff3380652c756d96e8e5d5e9f1284)
- [A 到期全额领取](https://sepolia.basescan.org/tx/0x4ef46798b3198a79dcdb96602bda5abd12e0a2e549ab141497506cf5d91b56ed)
- [B 到期全额领取](https://sepolia.basescan.org/tx/0x77dc30703ae6c482e918a3b85160c7fb497385e92c14d8d56765dfa414d3471a)
- [C 到期全额领取](https://sepolia.basescan.org/tx/0x8c5fcc0301874e91840bd4590dad5e9de375180cbcaef11ccefbff2a44e7b78f)

三笔部分领取均按各自交易所在区块的实际秒数，分别计算历史和新购买的已释放额度；链上累计已领数量与计算结果一致。TGE 后购买已被拒绝。

## 最终结算

| 买方 | 最终累计已结算（含旧已结算） | 最终钱包 SUGAR | 重复领取 |
| --- | --- | --- | --- |
| A | 200.032753558666666666 | 200.032753558666666666 | 拒绝 |
| B | 150 | 150 | 拒绝 |
| C | 200 | 200 | 拒绝 |

累计已结算共 `550.032753558666666666 SUGAR`，其中旧结算 140，本轮统一合约实际发放 `410.032753558666666666`。新合约 `outstandingObligation()` 与 SUGAR 余额均为 0；没有把历史已结算部分再次发放。管理钱包还成功提取预售收到的 75 测试 USDT、75 测试 USDC 和 0.00001 测试 ETH。

## 短周期时间表

| 节点 | 北京时间，2026-10-21 | Unix 秒 |
| --- | --- | --- |
| TGE / 销售截止 | 16:34:56 | 1792571696 |
| cliff 结束 | 16:35:56 | 1792571756 |
| 全部释放 | 16:38:56 | 1792571936 |

释放时间通过构造参数缩短，实际等待测试网时间推进；未修改合约逻辑或模拟链时间。生产仍使用纽约 TGE 2027-01-23、cliff 结束 2027-07-23、全部释放 2029-07-23。

本轮短周期实例已结束销售并完成释放，地址用于审查和复核交易；它不是仍开放购买的长期前端联调实例。

## 防重复与权限验证

已通过实际 RPC 模拟调用确认：未备资导入、重复管理导入、重复钱包迁入、cliff 前领取、非管理员提币、非预售地址登记、非管理员历史导入和普通地址间转账均被对应权限或业务条件拒绝。拒绝场景使用 `eth_call`，不会为了制造失败记录额外发送消耗 gas 的交易。

## 证据与复用

- [逐步交易回执、区块号、检查结果与固定构造参数](reports/presale-v2-base-sepolia-rehearsal-20261021-v1.json)
- [已部署参数及角色检查](reports/presale-v2-base-sepolia-rehearsal-20261021-v1-deployment-checks.json)
- [TGE 后停止购买检查](reports/presale-v2-base-sepolia-rehearsal-20261021-v1-tge-checks.json)
- Ignition 部署记录：`ignition/deployments/presale-v2-base-sepolia-rehearsal-20261021-v1/`；测试夹具记录为同名加 `-fixtures`。
- 演练命令：`pnpm run rehearse:base-sepolia:presale-v2`。重复执行读取已有回执，继续未完成步骤；`-- --status` 只显示当前报告。
- 三名买方的测试密钥保存在被 Git 忽略的 `.env.presale-rehearsal`，不写入公开报告。继续本轮需要保留该文件。

公开 RPC 曾在成功回执后返回过期的 `latest` 状态，导致一次购买预检查失败，未发送该次购买交易。脚本随后固定到确认区块读取和预检查，并使用两次确认，已成功继续原有交易序列；没有重复部署夹具或重复执行已完成的业务交易。
