# Sweet RWA · Base Sepolia 部署和链上测试

2026-12-12 19:08:58（北京时间） · 链 ID 84532 · 复核区块 70759347 · [交易回执、地址、角色和实测样本](sweet-base-sepolia-20261212.json)

**执行结果**　130 笔交易均有成功回执，含 32 笔直接部署。两个 pSUGAR 合约由各自的代理初始化时创建，共 34 个不同合约地址。按回执的 gasUsed × effectiveGasPrice 加 L1 费估算，共消耗约 0.000370856 枚测试 ETH。134 项脚本检查通过，其中 29 个预期拒绝场景使用 `eth_call` 模拟，未发送失败交易。

**使用范围**　独立测试批次，管理员为项目提供的测试账户 `0x8A631f184b529f5E575450FE3c5371E8E4513850`。另用独立的测试买家、登记员、财务和发布人。DAO 配额由该测试管理员代持，现金治理财库单独部署。没有操作主网、团队多签、旧预售或旧代理，没有导入真实持有人、真实付款或经营数据。

## 两套环境如何选

标准期限供后续测试预售使用。第五轮开放，管理员可暂停和恢复，未设置截止日期，尚未确认 TGE。已用 75 模拟 USDC 买入 100 pSUGAR。正式币供应为 0。TGE 后锁定 6 个自然月再线性释放 24 个月，质押为 180 天，分红按 UTC 季度。私募参数 9 个月等待、21 个月释放仅供测试。该实例已将空历史台账封账，后续若要演练另一批旧账，需要新建独立实例。

短周期演练已关售、发行并完成领取。锁定 30 秒、线性释放 60 秒、质押 30 秒、模拟季度 60 秒、融资计息日 60 秒，治理延迟 15 秒。以上时长仅用于演练。标准版融资合约已部署，资金往来在短周期融资合约上执行。网站接入 Lock & Vesting 应使用表中代理地址，勿指向实现合约。

| 模块 | 标准期限 | 短周期演练 |
|---|---|---|
| SUGAR | [0x4676eED06c89c45251A10425157884EECC9Af0B1](https://sepolia.basescan.org/address/0x4676eED06c89c45251A10425157884EECC9Af0B1) | [0x29D00A594F5D6Ce187deD585A5C8c69C06155Ac5](https://sepolia.basescan.org/address/0x29D00A594F5D6Ce187deD585A5C8c69C06155Ac5) |
| 第五轮预售 | [0x43efB930F38E7A8e0af5DbD27A7E95329dDf5393](https://sepolia.basescan.org/address/0x43efB930F38E7A8e0af5DbD27A7E95329dDf5393) | [0x6cE07d79F9340885FD7A706d598882599Cef9bE8](https://sepolia.basescan.org/address/0x6cE07d79F9340885FD7A706d598882599Cef9bE8) |
| Lock & Vesting 代理 | [0x04e58f381Bc98b341bFdcAf741875b9Ca81Ed801](https://sepolia.basescan.org/address/0x04e58f381Bc98b341bFdcAf741875b9Ca81Ed801) | [0x6c154D716D7EFe0D34f63257ADD8e9B985B0db5c](https://sepolia.basescan.org/address/0x6c154D716D7EFe0D34f63257ADD8e9B985B0db5c) |
| pSUGAR 凭证 | [0x52b28d054a84e2A63db0A8c420E54CA8d8aAF532](https://sepolia.basescan.org/address/0x52b28d054a84e2A63db0A8c420E54CA8d8aAF532) | [0x7Cab1E5Fa71999fD89670bada3E84A8aCCA3EeCA](https://sepolia.basescan.org/address/0x7Cab1E5Fa71999fD89670bada3E84A8aCCA3EeCA) |
| 官方质押 | [0x73926aEf4cE1DAa212723D468830734D9B6c7bbD](https://sepolia.basescan.org/address/0x73926aEf4cE1DAa212723D468830734D9B6c7bbD) | [0x1C7811E175e43ed5e8EECf575A8c667483810738](https://sepolia.basescan.org/address/0x1C7811E175e43ed5e8EECf575A8c667483810738) |
| 分红 | [0x93Ee8Ff0F7B4ec8d63D63dbDD7A20820C1eDb919](https://sepolia.basescan.org/address/0x93Ee8Ff0F7B4ec8d63D63dbDD7A20820C1eDb919) | [0x9938E56d90df7397cd6A88c092F17ac4098718aB](https://sepolia.basescan.org/address/0x9938E56d90df7397cd6A88c092F17ac4098718aB) |
| 融资 | [0xd48b2358abee5a074F54EE40f4e535e14d6777f1](https://sepolia.basescan.org/address/0xd48b2358abee5a074F54EE40f4e535e14d6777f1) | [0xc795E86888fbC6C2632592B127171AD998B6f052](https://sepolia.basescan.org/address/0xc795E86888fbC6C2632592B127171AD998B6f052) |
| 扩产储备销售 | [0xe6dB29B79995330E828F779e0C9528c27AFA8ef4](https://sepolia.basescan.org/address/0xe6dB29B79995330E828F779e0C9528c27AFA8ef4) | [0x5d28F60bEDDa6B72D8EB15BF2Fe6635Ddb0E3017](https://sepolia.basescan.org/address/0x5d28F60bEDDa6B72D8EB15BF2Fe6635Ddb0E3017) |

其他测试模块包括 [历史台账](https://sepolia.basescan.org/address/0xeA63911C28f5138D2155933df9F3Fd7a6CA8B847)、[商品供应池](https://sepolia.basescan.org/address/0x0Cd70Ac8890DFDd637412DbcB249614eaaf684db)、[1 吨系列](https://sepolia.basescan.org/address/0x5eFA3b8e3B6a0eA8ce4520f083c90909A8B12d02)、[250 kg 系列](https://sepolia.basescan.org/address/0x39dFCD0FA2Facda73D8B9FEe0a0BB0677215E49E)、[治理时间锁](https://sepolia.basescan.org/address/0xe8E284ad050F962a3B99aF716Fa999084a52cc4a)、[现金财库](https://sepolia.basescan.org/address/0x7362E0FF86a990d2B55Fd08aD103949A5bcDd90b)、[LP 锁仓](https://sepolia.basescan.org/address/0xa63Fb6F52363fecC030C911F7fa0754f3f1beA85)。

两套共用 [模拟 USDC](https://sepolia.basescan.org/address/0x9497dFb23b0700aeD6B3FbFD55c2dC10C0e1154D)、[模拟 USDT](https://sepolia.basescan.org/address/0x542e3c1f8a4393dF145cA08471cB534Ab51A2237) 和 [模拟 ETH 报价源](https://sepolia.basescan.org/address/0x112A6309929C5f0186B85cD8ccC2C9811a321312)，每套的 SUGAR、pSUGAR 和领取台账独立。模拟稳定币允许任意铸造，报价可被更新。模拟报价超过 3,600 秒未更新时 ETH 购买会因报价过期而被拒绝。建议用模拟 USDC 复测。切勿将这些合约当成真实收款地址。

## 交易与复核

| 环节 | 样本和实际结果 | 可核查交易 |
|---|---|---|
| 开关和购买 | 仅管理员可启动。暂停期间拒绝认购，恢复后 75 模拟 USDC 按 0.75 买入 100 份 | [暂停](https://sepolia.basescan.org/tx/0xff358d80007d7d88861351a2732cb56d5f6655eb6e093f86078a476f141c6454) · [恢复](https://sepolia.basescan.org/tx/0xa5f64a7c9b8b5dc0265d8c9ea17045003cd9c28f0a79660acc09a5481b56fc21) · [购买](https://sepolia.basescan.org/tx/0x5e533610431c0393c39ca2f53f2c7d3b2c05ab8475a803349bc77085c8600380) |
| 历史登记 | 从 3 个模拟合约的购买日志读取第 1 轮 10、原第五轮 50、续售 50，加入第 3 轮模拟现金 2.25。4 笔合并为 3 组钱包与轮次，重放后仍为 112.25 | [登记](https://sepolia.basescan.org/tx/0x6dc89a145b06b5af06bbf86f3721d47e0e740f8572ddfc5d8af072710b02cfa3) · [复核封账](https://sepolia.basescan.org/tx/0x2bfd041ace71e26326ad4d4aadef7236fc574a37b2d7a166725c333e6c0a0d3a) · [装载](https://sepolia.basescan.org/tx/0xff275195146ea3c2712c743d3e3f14ca1344dfb6b6df7de5624a8230f3ea2692) · [重放](https://sepolia.basescan.org/tx/0x77b5db6c7be9e98dd389e133fa163ff6a0f2211537441548b3d519e0f74e819e) |
| 新增认购 | 另买 100 枚，现金登记 7.50 美元折合 10 枚，复核后合计 222.25。现金待核时禁止关售 | [认购](https://sepolia.basescan.org/tx/0x4b80c096632fd30ddf4866abc9d907572f4a97ea71309e433de10430251a89ea) · [提报](https://sepolia.basescan.org/tx/0x6a25d43471f48bd015b51e6cc952eb1d380d52a2fed45ef4ec3c17d7ac9c3d12) · [复核](https://sepolia.basescan.org/tx/0x4bf61e2ec88e014f0bfc3c5da25b59d47dd8887208106a866584009ed55aa0bd) |
| TGE 和财库 | 2026-12-12 19:00:13 演练发行 2,000,000,000 枚。预售托管 222.25 枚，未售 249,999,777.75 枚加原配额 360,000,000 枚归 DAO。五轮均从同一 TGE 起算 | [最终关售](https://sepolia.basescan.org/tx/0x2422baeb5faf8b88075ba658ec8ff113b9a92f4f1a38e275fd01f24e22277d67) · [发行与划转](https://sepolia.basescan.org/tx/0xe4177c20068ab077a285e7dd0b42fc5da35ccc1e7c550625576eab6d2e9b323b) |
| 领取和质押 | 1 比 1 领出 222.25 枚，凭证和托管未偿金额归零。质押 40 枚后直持 182.25 枚，过期未取仍计奖励。取回后直持 222.25 枚，奖励资格归零 | [领取](https://sepolia.basescan.org/tx/0xc0cdfcdcf3aaa2a04c674faeb6efd93acbc18d99e5fb44c31266efdfe1af4e7f) · [锁仓](https://sepolia.basescan.org/tx/0xf9298ad25bff968a0b29cf45a2eb0eb945e89ccfdada823285f9e6283710bd69) · [取回](https://sepolia.basescan.org/tx/0xbb4ff29263b12b811c4973de0c14073135ecd5c417e46f196ae50be92dd6e19a) |
| 分红 | 实收两次各 1,000 模拟 USDC。财务登记并复核，发布人独立发布。仅 1 名模拟受益人，两期实领合计 2,000，待付归零 | [入金](https://sepolia.basescan.org/tx/0x1aa98191bcc2d1eea328feafccf04072110f6c801a7f61795100dac2e0226e77) · [归期](https://sepolia.basescan.org/tx/0xa510d069a7b366f64c0445094cd800540a7eb61683d04220cdec583591db5c80) · [审批](https://sepolia.basescan.org/tx/0x3725b81f5c772f7c0dd6fd11b2f1ea0874678d2adfa4005af0fe8aae34ba1cec) · [发布](https://sepolia.basescan.org/tx/0x845bfb661f0e10e69d9cbbd202cbb19542aec16dcaee66f44848fdc9e419804f) · [首期领取](https://sepolia.basescan.org/tx/0x88eb051a93d1bbff1739822156f815e5fab932eecaf3a0dca05172dd0619954f) · [次期领取](https://sepolia.basescan.org/tx/0x619b8d8f1aeb10f2bc5a48bc737723f592b67bb840391ad5126dbc8f7d7a37ea) |
| 商品 | 同一供应池初始可售 12 吨。主系列买入 10 吨后，250 kg 系列剩余容量 8 份。暂停新增后，仍可完成 3 + 7 吨双边验收，待交数量与商品凭证供应量均归零。仅为模拟签收 | [购买](https://sepolia.basescan.org/tx/0x8a9d25c8ee7de8bb42e561888dbe0fdb398c5bc0ef15285f6b5ae71020e8bca2) · [签收 3 吨](https://sepolia.basescan.org/tx/0xc9e26ce8e6ac4fcbeb2bda0a27443cef2cb9a687fa480bbe98d5cf601c7e7269) · [签收 7 吨](https://sepolia.basescan.org/tx/0xd6abfb4953e1a3ecaec15dbbe8e69f008d6e97cd29d9da526fa7c4f825bff2a2) |
| 现金融资 | 短周期批次认购 365，年利率参数 5%，模拟 1 天利息 0.05。实付 365.05，待偿归零。另一批认购 10 未达最低 20，全额退款。均为模拟 USDC | [成立](https://sepolia.basescan.org/tx/0xc95835bf7410be9c6cdfa023d2b65e10cd4318829488269836d04bfd34587792) · [备款](https://sepolia.basescan.org/tx/0xa7774fbb684d8eceed1b2deb21c545daaeb9252b02b9718a0eda003b7f714e68) · [本息](https://sepolia.basescan.org/tx/0xa16f4fa135d8033e9237ee1cdabc5c36820c96b5e6eb217b9292a37ea78924df) · [退款](https://sepolia.basescan.org/tx/0xd0ce199ad75fcc3a8adf0f94e452eed58411e01c94749f659f22cef1dc011c00) |
| 治理 | 以 1,000 模拟业绩为基数收取 50 + 50，延迟提案后花费 60 回购销毁 60 枚，剩余 40。演练币销毁后供应量为 1,999,999,940 枚 | [收款](https://sepolia.basescan.org/tx/0xd08023022059ec6d77312289a614de20ea0af37fca94769f11c01d79f379e48f) · [提案](https://sepolia.basescan.org/tx/0xf51de50c300b9b8685087b7fdc955bb01bb821f16cf208d4257fb3b849100c46) · [执行](https://sepolia.basescan.org/tx/0xc6055364e3c876a19ff93316d8c36bc15c7448f86229dd139efcc263c3b78ddc) |
| 扩产与 LP | 从 DAO 转入独立专户 10 枚，卖出 6 枚，收款 12 模拟 USDC，余下 4 枚退回专户。另锁入 100 枚模拟 LP，解锁时间为 2027-12-12 19:08:45，提前提取被拒绝 | [购买](https://sepolia.basescan.org/tx/0xed8773b3e9907437cf947a7df64c31447b069bd836cb1f393214d2982a268ac0) · [退余量](https://sepolia.basescan.org/tx/0xb2feb82cd784c47f094da988a24d176ba809ba9feee5777b566b4f6d0227d760) · [锁定](https://sepolia.basescan.org/tx/0x534441a87b515c0d3287c19eae0fe8a9a11ba3290b3fa1ddb7dad4856ecf1f2d) |

## 积分和官网核对

| 模拟期 | 四个历史采样区块 | 基础池最低值 | 奖励池最低值 | 两池实付（模拟 USDC） |
|---|---|---:|---:|---:|
| 首期，全部预售未领 | 70756996、70757071、70757146、70757206 | 222.25 | 222.25 | 300 + 700 |
| 次期，持有与锁仓并存 | 70757341、70757386、70757466、70757546 | 222.25 | 40 | 300 + 700 |

次期前两个区块在锁仓期内，后两个区块在到期后、取回前。每期四次采样，两池各取最低值。再将四个样本映射到 UTC 一天的四个时段，用正式计分函数交叉检查。只有单个受益人，单叶证明为空。多用户分配、实际自然日和季度仍需正式索引验证。

直接复用官网 test 分支的查询函数和 ABI，以测试网客户端显式指定新地址。领取交易的收款代理、发送人及调用数据与网站接口一致。查看演练历史区块可见下列状态。

| 区块 | 网站状态 | 可领取 SUGAR |
|---:|---|---:|
| 70756724 | 锁定中 | 0 |
| 70756996 | 可以领取 | 92.604166666666666666 |
| 70757235 | 可以领取 | 222.25 |
| 70757236 | 已领完 | 0 |

本次脚本加载网站模块时，默认构建配置的链 ID 为 8453，联调显式使用 84532。网站未切换地址，未实测浏览器钱包签名、生产网站或后端索引。网页上线前需同时核对网络、地址、未定日期展示、旧版本入口、分红披露以及历史账目。

## 复核方法与边界

- 51 个 Solidity 文件编译成功，209 项本地测试通过，TypeScript 严格检查通过。测试钱包、模拟现金登记和经营参数均不对应实际投资人或糖厂业务。
- 链上复核逐笔核对回执状态、区块、发送人、目标或创建地址，检查不同合约地址的代码，并核对领取、现金到账、供应与未偿金额。交易确认情况以复核区块为准。未向区块浏览器提交源码验证，未完成第三方审计。
- 在 sugarContracts 根目录有生产配置编译产物时，可运行 `node scripts/sweetBaseSepolia.mjs website verify` 进行只读链上复核。该组合无需签名，使用公开 Base Sepolia RPC，需同级 sugarcoin-test 目录。成功后更新本地记录。复核针对本批结算状态，后续调账、继续演练或标准环境 TGE 后结果可能不同。
- [运行脚本](../../scripts/sweetBaseSepolia.mjs)与本批记录配套。写入阶段依次为 setup、standard、import、launch、claims、governance、goods、finance、capital。使用相同日志断点恢复时，已确认步骤会跳过。勿并行运行、删除日志或手动重发状态未明的交易。如中断先依据交易哈希、签名地址和 nonce 核查，错过融资窗口需按合约规则另行处理。
- 主网前仍需完成真实旧账归属与现金凭证复核、库存及报价接入、真实资产和团队多签配置、独立审计与网站联调。商品权益转债不在本次范围内。
