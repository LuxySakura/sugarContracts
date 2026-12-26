# 归档：旧代币方案 Base Sepolia 演练

这是此前版本的链上验证记录，不能用于宣称当前独立第5期入口已经验证。当前入口见 [第5期部署说明](fifth-round-deployment.md)，迁移与锁仓演练已按用户要求暂停。

2026-10-21 已完成独立版本的真实链上演练，**60 项检查全部通过，六个合约源码全部验证**。本地 production 配置 91 项回归通过，其中独立预售、统一锁仓和快照导出共 37 项；TypeScript 检查通过。原预售的两个跳过分组保留，没有改动其历史实现。

网络 Base Sepolia，chainId 84532；演练从北京时间 17:36:09 开始，17:54:06 完成。50 条操作交易保存在报告中，部署和绑定交易另存于 Ignition journal。此次没有主网部署或主网写交易。

## 新部署地址

| 用途 | 已验证合约 |
| --- | --- |
| 独立第五期 PresaleV2 | [0x8440117E66C09AA1Aa669F2bf77d410b8c5E0F48](https://sepolia.basescan.org/address/0x8440117E66C09AA1Aa669F2bf77d410b8c5E0F48#code) |
| 统一 PresaleVesting | [0xA96726087F78008e8cE80401615Cd2c199BaaEC0](https://sepolia.basescan.org/address/0xA96726087F78008e8cE80401615Cd2c199BaaEC0#code) |
| 原版四期预售测试实例 | [0x049e8dF00ACb01f505cC1008d76A13745546beD5](https://sepolia.basescan.org/address/0x049e8dF00ACb01f505cC1008d76A13745546beD5#code) |
| 受限测试 SUGAR | [0x45fa932a0C6DD62E8c7c9775096c630F1DA61d5F](https://sepolia.basescan.org/address/0x45fa932a0C6DD62E8c7c9775096c630F1DA61d5F#code) |
| 测试 USDT | [0xf91B9A5380d53cF4648f93ffE9AaFB07711e1b08](https://sepolia.basescan.org/address/0xf91B9A5380d53cF4648f93ffE9AaFB07711e1b08#code) |
| 测试 USDC | [0x2aea3890e3D82b37caF16A5F0724b7b5a9EBD27C](https://sepolia.basescan.org/address/0x2aea3890e3D82b37caF16A5F0724b7b5a9EBD27C#code) |

新预售与锁仓 owner 为演练账户 0x8A631f184b529f5E575450FE3c5371E8E4513850。测试 ETH/USD 使用 Base Sepolia 的 Chainlink feed 0x4adc67696ba383f43dd60a9e78f2c97fbbfc7cb1；稳定币均为 6 位精度。测试 SUGAR 保留主网式转账角色和全局未开放交易的限制，购买与领取依赖锁仓角色，不依赖 enableTrading。

## 独立性与固定快照

1. 原预售实际完成四期购买：A 共 200、B 50、C 100 SUGAR，合计 350。
2. 固定快照区块为 **48403617**，当时第四期仍 active。
3. 将原预售 owner 转给测试不可用地址 0x000000000000000000000000000000000000dEaD，确认演练管理员无法 pauseRound。
4. 快照后 A 又买 1，新买方（演练 admin）也买 1，原预售实时总量达到 **352**，A 实时购买量达到 **201**。
5. 新合约仍按固定总量 350 部署并封存名单，A 的历史原始额度仍为 **200**，新买方不在名单内，不能迁入。旧销售始终保持 active，没有回收其库存或暂停旧入口。

快照注册分两批，由实际管理 CLI 完成，然后封存。未完整登记不能封存；未封存不能入库；封存后不能改写；第一至第四期不能重新启用。CLI 在旧预售继续成交后重新导出同一截止区块，仍得到三位买方、350 枚，验证固定区块读取不受后续销售影响。

## 三币购买与历史入库

先执行第五期购买，再导入历史，验证二者可并行且互不覆盖：

| 买方 | 第五期付款 | 新增权益 | 历史原始额度 / 已结算 | 历史实际入库 |
| --- | --- | --- | --- | --- |
| A | 0.00001 ETH | 0.0327947279772 SUGAR | 200 / 40 | 管理路径迁入 160 |
| B | 75 测试 USDT | 100 SUGAR | 50 / 0 | 用户 approve 后原子迁入 50 |
| C | 75 测试 USDC | 100 SUGAR | 100 / 100 | 已全额结算，无额外入库 |

ETH 按购买回执区块的有效报价核对；两种稳定币收入均为 75。第五期购买不增加买方 SUGAR 钱包余额，增加统一锁仓额度与资产。历史入库前尝试用已为第五期入库的资产抵充历史义务，被拒绝。

管理 import 命令跳过已经自行迁入的 B；再次执行 import 处理 0 条记录，不产生重复交易。管理导入和用户迁入重复调用均被拒绝。全部历史登记入库后 closeLegacyImport 成功，后续操作不能重置历史已结算数。

完成购买和历史迁移后：

- 历史原始额度 350，已结算 140。
- 第五期购买 200.0327947279772。
- 统一总分配 550.0327947279772。
- 实际锁仓和剩余领取义务均为 410.0327947279772。
- 新预售销售统计为固定历史 350 加新购买，没有重复计入历史迁移。

## 真实时间领取

本轮使用短周期测试时间，不是生产时间：

| 节点 | Unix 秒 | 北京时间 2026-10-21 |
| --- | --- | --- |
| TGE / 销售截止 | 1792576162 | 17:49:22 |
| cliff 结束 | 1792576222 | 17:50:22 |
| 全部释放 | 1792576402 | 17:53:22 |

cliff 前三位买方模拟 claim 均被拒绝。cliff 后真实发送三笔部分领取，按各自回执时间计算线性进度并核对；C 的历史已全额结算，不会抵掉第五期的新释放。

到期后再次真实领取，三位买方的累计已领等于各自全部分配，重复领取均被拒绝。最终统一锁仓余额 **0**、剩余领取义务 **0**。A 最终钱包为 201.0327947279772，包含截止区块后额外购买、没有迁入本快照的 1 枚；B 为 150，C 为 200。已承认的历史结算计入累计已领，不代表均由新合约转出。

到期购买被拒绝；演练 owner 成功提取 ETH、USDT、USDC 三类销售收入。该演练实例已到期，持续前端测试应另建新时间窗口。

## 关键交易

| 操作 | 交易 |
| --- | --- |
| 旧 owner 转为不可用地址 | [0xf4b806…740d3](https://sepolia.basescan.org/tx/0xf4b8060cda2335b2ff7a4e4868db4d724b735f1be5605c73dc713be1004740d3) |
| 封存历史快照 | [0x01202e…18033](https://sepolia.basescan.org/tx/0x01202eaa936a2a69dd58e0a974258a8feaae908f9f2607002d26964dade18033) |
| 第五期 ETH | [0xda8f96…ad41](https://sepolia.basescan.org/tx/0xda8f969e48e97ae7ebaa57189a4814dfa23df446c65002a89863cca96f88ad41) |
| 第五期 USDT | [0x2b7ba1…850f](https://sepolia.basescan.org/tx/0x2b7ba10c76a28cbe6ec0fa2c454e333519172f2db94ed17bdf12d996f89f850f) |
| 第五期 USDC | [0x8faf0d…cefa](https://sepolia.basescan.org/tx/0x8faf0de9c0722b7e0addde55cd3f9b6455dea60fd2f34d731f7a7e05d222cefa) |
| B 实际钱包迁入 | [0x64bf82…963f](https://sepolia.basescan.org/tx/0x64bf8239322578b25a2b3aff2d6be960bbdc6ae0404fcb78fb88335f97ea963f) |
| A/C 管理导入 | [0xf5af9e…6d70](https://sepolia.basescan.org/tx/0xf5af9ef61fc74b1ac01ec0b31b3e039bcc57a750219e09c3913d27c94e5d6d70) |
| C 部分领取 | [0x3d48e0…3b91](https://sepolia.basescan.org/tx/0x3d48e0abe51d66776370ebe638a8fa9dbf2be1db64bbf6eee9620c930ea93b91) |
| A 最终领取 | [0x34b254…9ff0](https://sepolia.basescan.org/tx/0x34b25463a548b7419451ab9eb1087d7129fde64d48b56e228682bb22de249ff0) |
| B 最终领取 | [0x713da6…0d84](https://sepolia.basescan.org/tx/0x713da6bb420a10914074683d7a6aaf3ad070905cbbb3bb05f06953d125910d84) |
| C 最终领取 | [0xb24bf0…413d](https://sepolia.basescan.org/tx/0xb24bf0af7e4e7f312731c9526f70f5b77d55cacd59befc3bba9c26f79e40413d) |

## 可复现记录

- [60 项检查、操作交易和最终状态](reports/presale-v2-independent-base-sepolia-20261021-v1.json)
- [实际已核对并封存的测试快照](reports/presale-v2-independent-base-sepolia-20261021-v1-snapshot.json)
- [CLI 再次导出的原始快照，结算数保留 null](reports/presale-v2-independent-base-sepolia-20261021-v1-exported-snapshot.json)
- [六个合约源码验证结果](reports/presale-v2-independent-base-sepolia-20261021-v1-source-verification.json)
- Ignition 部署目录：`ignition/deployments/presale-v2-independent-base-sepolia-20261021-v1` 及其 `-fixtures` 目录。

运行 `pnpm run rehearse:base-sepolia:presale-v2` 可恢复同一记录；已完成时跳过交易与已记录的源码验证。不能将 mock 的充足测试总供应视为主网已备资，现有主网 SUGAR 没有增发入口。
