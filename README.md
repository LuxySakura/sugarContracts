# Sugar Contracts

Sweet 的预售在 TGE 前关售，正式发行流程包含凭证、释放、质押、季度分红和商品履约。独立储备销售合约 `SugarReserveSale` 仅保留[源码](contracts/issuance/SugarReserveSale.sol)和[测试](test/reserveSale.test.ts)，未纳入部署。

## 本地验证

在安装锁文件对应依赖的环境中运行 `pnpm run test:local`，再运行 `pnpm run typecheck`。前者按 production 编译配置生成 ABI 和类型，在 Hardhat 内存链执行测试。清理后需先重新编译再检查类型。

## 技术栈

- Hardhat 3
- Hardhat Ignition
- viem
- TypeScript
- OpenZeppelin Contracts
- Base / Base Sepolia 网络配置

## 目录结构

```text
contracts/
  issuance/                # 固定供应、预售、历史适配、释放与 LP 锁。独立储备销售仅保留源码和测试
  distribution/            # SugarLockPool、官方质押、季度经营分配与更正
  commodity/               # SugarGoodsToken、同质资源池、报价与履约
  finance/                 # 现金认购融资批次
  governance/              # 延时执行与现金财库
  interfaces/              # 外部接口
  mocks/                   # 本地测试替身
  *.sol                    # 已有代币、预售、托管代理、归属与预言机

config/
  sweetPresale.ts          # 旧四轮与管理员控制的第五轮，不预设截止和 TGE
  beneficiaryPoints.ts     # 受益人按日计分
  quarterlySettlement.ts   # 季度材料生成和复核
  presale.ts               # 原预售参数，保留兼容

scripts/
  preparePresaleBook.ts    # 历史认购制表，离线命令不发送交易
  sweetBaseSepolia.mjs     # 独立测试演练和回执记录，仅限 84532

ignition/
  modules/                 # 历史 Ignition 部署模块
  parameters/              # 按网络拆分的部署参数
  deployments/             # Ignition 生成的部署状态和地址记录

test/                      # Hardhat 测试
hardhat.config.ts          # Hardhat 3 配置
package.json               # 项目命令
.env.example               # 环境变量示例
```

`scripts/sweetBaseSepolia.mjs` 仅适用于测试网。`scripts/testWebRollingLocal.mjs` 需要同级 `sugarcoin-test` 工作区，在本地 Hardhat 内存链运行。历史 Ignition 记录不表示新版已部署。
