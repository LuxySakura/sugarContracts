# Sugar Contracts

网页手动联调请使用 [Base Sepolia 分钟版](docs/frontend/sweet-web-minutes.md)。该实例独立于标准期限版和自动化秒级演练，锁定 2 分钟、释放 8 分钟、质押 3 分钟、分红 4 分钟一期。

基于 Hardhat 3、TypeScript、viem 和 OpenZeppelin Contracts。新版 Sweet RWA 见[建设清单与审查记录](docs/Sweet-RWA-contract-checklist.md)和 [Base Sepolia 测试记录](docs/reports/sweet-base-sepolia-20261212.md)。标准期限实例与短周期演练实例使用不同的代币及领取代理。旧 Ignition 网络参数、地址和操作说明属于历史方案，请勿将它们用于新版。

## 本地验证

在安装锁文件对应依赖的环境中运行 `pnpm run test:local`，再运行 `pnpm run typecheck`。前者按 production 编译配置生成 ABI 和类型，在 Hardhat 内存链执行测试。清理后需先重新编译再检查类型。

可选的网页联调测试 `node scripts/testWebRollingLocal.mjs` 在本地链 31337 上验证 TGE 前后的购买和领取。它与 `scripts/lib/sweet-web-check.mjs`、`scripts/lib/sweet-website.mjs` 都会导入相邻的 `../sugarcoin-test/` 项目，需要先安装该项目的依赖。合约本地测试可单独运行。

## 数据与部署记录

- 仓库保留示例输入、合约参数、前端 ABI 和部署记录。保留 `ignition/deployments/` 各实例的编译信息、交易日志和地址文件，以便验证和恢复。
- 主网买方名单、逐地址持仓、来源日志和迁移快照只保存在本地。新导出的明细请写到 `config/generated/`，共享文档只列出核对方法和汇总结果。
- 本地真实输入使用 `config/manual-presale.json`、`config/presale-book.json` 或 `config/vesting-allocations.json`。提交前检查 `*.example.json` 仅包含模拟数据。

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
  legacy/                  # 单期托管和早期迁移，仍有历史使用者
  interfaces/              # 外部接口
  mocks/                   # 本地测试替身
  *.sol                    # 已有代币、预售、托管代理、归属与预言机

config/
  sweetPresale.ts          # 旧四轮与管理员控制的第五轮，不预设截止和 TGE
  presale-book.example.json # 模拟旧四轮、原五轮、续售及现金认购
  beneficiaryPoints.ts     # 受益人按日计分
  cashReconciliation.ts    # 团队可选的线下对账，合约只按指定账期入金分配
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

历史 Ignition 项目的操作约定

- 合约部署：使用 `hardhat ignition deploy`
- 合约验证：使用 `hardhat ignition verify`
- 部署参数：写入 `ignition/parameters`
- 部署记录：保留在 `ignition/deployments`
- 临时交互脚本：仅在确有链上维护需求时再新增，不能替代部署 module

## 独立第 5 期预售历史记录

`ignition/modules/FifthRound.ts` 与 `config/fifth-round.base.json` 对应原 2.5 亿枚方案。最初的纽约 2026 年 11 月 30 日及测试参数中的 2027 年 1 月 23 日均属历史配置，无法表示续售是否已关闭。续售合约需核实最终入口及永久关售事件。历史发行与新 20 亿枚模型分开核对。

[第 5 期部署说明](docs/fifth-round-deployment.md)、[主网接入记录](docs/frontend/mainnet.md)、[分轮计划与 UUPS 代理](docs/round-vesting-deployment.md)及[前端联调环境](docs/frontend/round-vesting.md)保留历史部署和测试证据。存量凭证继续使用原代理地址及 ABI。旧代理不能直接切换为新版正式币的托管实现。

[可视化架构与使用说明](docs/architecture-and-usage.md) 包含总体架构、购买和领取时序、分轮状态、历史数据路径、升级关系，以及用户与管理员操作步骤。

```bash
pnpm run test:fifth-round
pnpm run prepare:base:fifth-round
```

## 旧版五期预售 V2（归档）

下文保留旧代币及迁移方案的历史操作记录。

`PresaleV2` 仅销售第五期，额度 5,000 万枚、固定 $0.75，前四期只保留固定区块的历史统计，累计上限 2.5 亿枚。新合约不调用旧预售，也不依赖旧管理员或暂停旧合约。`PresaleVesting` 将完整历史快照分批登记并封存，然后通过管理导入或用户实际迁入结算历史权益；第五期购买实时入库。所有权益按纽约 TGE 后 6 个自然月 cliff、随后 24 个自然月线性释放，通过一个 `claim()` 领取。

完整命令、快照信任边界、已结算核对、实际备资与前端 ABI 接入见 [独立第五期部署说明](docs/presale-v2-deployment.md)。逐地址快照由管理方根据固定区块核对，封存后不可改写；历史已结算数不会抵扣第五期释放。

[Base Sepolia 独立版演练](docs/presale-v2-base-sepolia-rehearsal.md) 使用新的部署记录验证旧 owner 不可用、旧预售活动且继续成交、固定快照、三币购买和统一领取。旧迁移版本仅作为归档保留。

[主网部署准备](docs/presale-v2-mainnet-preparation.md) 说明固定截止区块、生产参数与仍需落实的实际备资。尚未发送主网交易。

```bash
pnpm run test:presale-v2
pnpm run deploy:base-sepolia:presale-v2
pnpm run deploy:base:presale-v2
```

## 常用命令

```bash
pnpm install
pnpm build
pnpm test
pnpm node
```

Base Sepolia:

```bash
pnpm run deploy:base-sepolia:sugar-oracle
pnpm run deploy:base-sepolia:sugar-token
pnpm run deploy:base-sepolia:sugar-vesting
pnpm run verify:base-sepolia
```

Base mainnet:

```bash
pnpm run deploy:base:sugar-coin
pnpm run deploy:base:sugar-oracle
pnpm run deploy:base:sugar-token
pnpm run deploy:base:sugar-vesting
pnpm run verify:base:sugar-coin
pnpm run verify:base:sugar-oracle
```

本地 Ignition 部署:

```bash
pnpm run deploy:local:sugar-coin
pnpm run deploy:local:presale
```

## 部署参数

部署前先检查 `ignition/parameters`：

- `sugar-price-oracle.base-sepolia.json5`
- `sugar-token.base-sepolia.json5`
- `sugar-vesting.base-sepolia.json5`
- `sugar-coin.base.json5`
- `sugar-price-oracle.base.json5`
- `sugar-token.base.json5`
- `sugar-vesting.base.json5`

`defaultAdmin`、`admin`、`rootManager` 这类权限地址可以在参数文件里显式配置；如果省略，module 会默认使用部署账户。`SugarVesting` 的 `rootManager` 授权会在部署后由部署账户发起，因此如果把 `admin` 配成非部署账户的多签地址，需要由该 admin 在部署后单独执行授权。

## 环境变量

复制 `.env.example` 为 `.env` 后配置私钥、RPC 和验证 API key：

```bash
PRIVATE_KEY_ADMIN=...
SEPOLIA_PRIVATE_KEY=...
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
BASE_RPC_URL=https://mainnet.base.org
BASESCAN_API_KEY=...
```

## 已知部署地址

Base Sepolia:

```text
PresaleSugarCoinModule#SugarCoin - 0x4cA87D18d2b4b79C33d3517c3E88735e719a2650
PresaleModule#Presale - 0x2Ef4E7b1B1f4F6fe7dFaEc330da13dC2345c722f
SugarPriceOracleModule#SugarPriceOracle - 0xdC2dc5D5B668c6f80F298489aCb7a342C16ffB6f
SugarTokenModule#SugarCommodityToken - 0xBb2D574c5DAeC882E95f26b903Bee889478fA75F
SugarCoinModule#SugarCoin - 0x2b9747C776627423C406322fcba8EA648FF2EFB2
SugarVestingModule#SugarVesting - 0x80b34346a76c49a42E55D4fea8e9Cec8567394A0
```

Base mainnet:

```text
SugarCoinModule#SugarCoin - 0x17E0a4B5a62C0fF8FeF8F09c4D0F18574C7AD22D
PresaleModule#Presale - 0x512C748222Adc10F251655a16812199D44938a2a
SugarPriceOracleModule#SugarPriceOracle - 0xac264F89478da43f99529C387285bc45CDB185dD
SugarTokenModule#SugarToken - 0x5da38b2aac403d7588cf01cbe991f20ecbd4ec37
```

注意：`ignition/deployments` 是 Ignition 的部署状态来源，修改 module 的 future id 可能导致 Ignition 认为需要重新部署。更新 module 名称、contract id 或 deployment id 前，应先确认对应链上的历史部署记录。
