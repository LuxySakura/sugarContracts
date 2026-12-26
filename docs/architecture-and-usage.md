# SUGAR 分轮预售系统：架构图与使用说明

根据2026-10-22的代码和部署记录整理。核心流程为：**支付购买 → 真实 SUGAR 托管 → 钱包收到 pSUGAR → 按轮解锁 → 用户领取真实 SUGAR**。本说明不部署合约、不设置计划，也不发送链上交易。

本地144项回归通过，Base Sepolia 已完成37项链上功能检查及源码验证；长期前端环境五轮计划均待定。2026-10-22 Base 主网已复用现有 SUGAR 和第5期预售，部署并验证正式锁仓代理和凭证，完成绑定、授权与开售，35项链上核对通过。主网五轮释放计划均待定，旧四轮迁移暂缓。地址与 ABI 见 [主网接入说明](frontend/mainnet.md)，使用时以链上查询为准。

## 1. 总体架构

```mermaid
flowchart TB
    USER["用户钱包 / 官网"]
    ADMIN["管理方"]
    ORACLE["外部 Chainlink ETH/USD 报价"]

    subgraph CORE["新合约系统"]
        TOKEN["SugarCoinV2<br/>真实 SUGAR：部署时一次发行"]
        SALE["PresaleV2<br/>第5期定价、额度、收款"]
        PROXY["SugarVestingProxy<br/>固定地址：保管资产与分轮账本"]
        LOGIC["SugarPresaleVestingUpgradeable<br/>锁仓、计算、领取、升级授权逻辑"]
        RECEIPT["SugarPresaleReceipt<br/>pSUGAR：不可转让的未领取凭证"]
    end

    subgraph LEGACY["历史迁移：正式适配器待实现，真实名单未导入"]
        RECORDS["前四轮购买记录 + 核实后的手动预售名单"]
        ADAPTER["历史迁移适配器<br/>快照、旧币结算、防重复兑换"]
        RECORDS -.->|"按地址、轮次、数量核实"| ADAPTER
    end

    TOKEN -->|"第5期库存分配"| SALE
    TOKEN -->|"2亿枚迁移储备"| ADMIN
    ORACLE -.->|"ETH 购买时读取报价"| SALE
    USER -->|"ETH / USDT / USDC"| SALE
    SALE -->|"真实 SUGAR 入库 + 第5期登记"| PROXY
    PROXY -.->|"delegatecall：执行逻辑"| LOGIC
    PROXY -->|"购买或历史结算时铸造"| RECEIPT
    RECEIPT -->|"钱包显示 pSUGAR 余额"| USER
    USER -->|"claimRound 或 claim"| PROXY
    PROXY -->|"销毁等量凭证，发放已解锁 SUGAR"| USER
    ADMIN -.->|"每轮设置计划 / 调用升级"| PROXY
    ADMIN -.->|"未来迁移备资"| ADAPTER
    ADAPTER -.->|"未来：真实新币入库 + 历史分轮登记"| PROXY
```

图中的历史适配器是待实现模块，目前主网与长期测试环境均未绑定历史来源。预售、真实代币、分轮锁仓和凭证已在主网部署；代理到实现的虚线是执行关系，不是代币转移。

| 组件 | 单一职责 | 资产或数据存放位置 |
| --- | --- | --- |
| `SugarCoinV2` | 真实 SUGAR 发行、余额、暂停和全局流通控制 | ERC20 余额账本；其中预售和代理各持有自己的余额 |
| `PresaleV2` | 第5期价格、额度、付款与购买记录 | 未售库存、收到的 ETH/USDT/USDC、买方成交记录 |
| `SugarVestingProxy` | 固定的托管和交互地址 | 已售 SUGAR、每轮计划、额度、已领取量、防重标记 |
| `SugarPresaleVestingUpgradeable` | 由代理执行的锁仓和领取逻辑 | 用户权益不存放在实现地址；升级替换实现 |
| `SugarPresaleReceipt` | 展示并销毁未领取凭证 | pSUGAR 余额，发行／销毁者固定为代理 |
| 外部 Chainlink ETH/USD feed | 将 ETH 付款换算为美元并检查报价时效 | 预售只读报价，不托管销售或领取资产 |
| 正式历史适配器，待实现 | 核实旧权益、处理旧币兑换并按轮结算 | 历史快照、旧币兑换记录；不是第五期购买的前置条件 |

真实 SUGAR 总量为2亿迁移储备加第5期额度。预售与锁仓都不增发真实 SUGAR；pSUGAR 是另一个资产地址，只表示未领取权益。管理员可提取预售收到的货款；当前锁仓实现没有管理员提取托管 SUGAR 的接口，升级权限的边界见第7节。

## 2. 购买与领取的实际顺序

```mermaid
sequenceDiagram
    actor U as 用户钱包
    participant P as 第5期预售
    participant T as 真实 SUGAR 合约
    participant V as 锁仓代理
    participant R as pSUGAR 合约

    U->>P: ETH 付款；或稳定币 approve 后购买
    P->>P: 检查窗口、价格、额度并记录成交
    P->>T: transfer 到锁仓代理
    T-->>V: 代理的真实 SUGAR 余额增加
    P->>V: registerPurchase(用户,5,数量)
    V->>V: 检查备资并增加第五轮额度
    V->>R: mint(用户,数量)
    R-->>U: 钱包 pSUGAR 余额增加
    Note over P,R: 付款、入库、登记和铸造同一笔交易，失败一起回滚

    U->>V: 到释放时间后 claimRound(轮次) 或 claim()
    V->>V: 计算已解锁量减已领取量，更新领取记录
    V->>R: burn(用户,本次领取数量)
    V->>T: transfer 到用户
    T-->>U: 用户收到真实 SUGAR
    Note over V,T: 销毁或转账失败，领取记录与资产变动一起回滚
```

pSUGAR 无法转账、授权转出或由用户自行销毁。只有代理在登记时铸造、领取时销毁。领取无需对 pSUGAR approve，也不需要 Merkle proof。合约不会定时主动发币，用户需要发起领取交易。

## 3. 每一轮独立经过哪些状态

```mermaid
stateDiagram-v2
    [*] --> Pending
    state "释放时间待定：可登记凭证，不可领取该轮" as Pending
    state "计划已设置：等待释放开始" as Locked
    state "线性释放中：可多次领取" as Releasing
    state "全部解锁：剩余权益均可领取" as Unlocked
    state "该用户该轮全部领取" as Redeemed
    Pending --> Locked: owner 为该轮设置一次计划
    Locked --> Releasing: 到达 releaseStart，且 releaseEnd 更晚
    Locked --> Unlocked: 到达 releaseStart，且与 releaseEnd 相同
    Releasing --> Unlocked: 到达 releaseEnd
    Unlocked --> Redeemed: 用户领取剩余数量
```

每轮计划包含 `lockStart`（锁定期开始）、`releaseStart`（cliff结束／释放开始）、`releaseEnd`（全部释放完成）和 `configured`。必须满足：

```text
预售截止 tgeTimestamp <= lockStart <= releaseStart <= releaseEnd
```

实币从购买或历史结算时就已托管，尚未到 `lockStart` 不会使其可转出。普通接口每轮只允许成功设置一次；其他轮仍可以待定。设置已过去的合法日期时，已经按计划累计解锁的数量立即可领。两项释放时间相等表示在该时刻全额释放。

`claimRound(round)` 只领一轮；该轮待定时报 `Release schedule not set`。`claim()` 汇总所有可领取轮次并跳过待定轮，全部无可领取量时报 `Nothing to claim`。

以下仅是计算示例，不是测试网或主网实际买方数据：

| 轮次 | 已登记额度 | 当前计划释放比例 | 此前已领取 | 当前可领取 |
| --- | ---: | ---: | ---: | ---: |
| 第1轮 | 1,000 | 50% | 200 | 300 |
| 第2轮 | 500 | 待定 | 0 | 0 |
| 第5轮 | 200 | 25% | 20 | 30 |
| 合计 | 1,700 | 各轮独立 | 220 | 330 |

该用户当前持有1,480枚 pSUGAR；汇总领取330枚后，得到330枚真实 SUGAR，pSUGAR 剩余1,150枚。第2轮计划没有设置，不阻塞第1轮和第5轮领取。

## 4. 用户怎么使用

1. 在官网连接 **Base Sepolia** 测试钱包，确认前端使用第8节的新地址。
2. 准备测试 ETH 支付 gas；选择 ETH、测试 USDT 或测试 USDC。稳定币精度为6位，approve 对象为**预售地址**，不是代理或凭证地址。
3. 购买成功后，查询 pSUGAR `balanceOf(wallet)`；钱包可能需要手动导入 pSUGAR 地址才能显示。此时真实 SUGAR 在代理托管，购买不直接发放可流通币。
4. 在领取页查看每轮额度、已领取量、计划是否设置和可领取量。待定轮次显示“释放时间待定”。
5. 有解锁额度时，调用代理 `claimRound(round)` 或 `claim()`。领取后核对 pSUGAR 减少、真实 SUGAR 增加。

当前长期测试环境的五轮计划均待定，因此可以测试购买和凭证，但暂不能领取。完整分轮领取及升级已在独立短期演练中验证，不能把短期地址与长期前端地址混用。

**已领取与已开放流通是两项状态。** 代理获得 SUGAR 转账权限可以发放领取资产，普通用户互相转账仍受真实 SUGAR 的 `tradingEnabled` 和暂停状态控制。需要开放流通时，由真实代币 owner 决定执行 `enableTrading()`。

## 5. 管理员怎么使用

第五期预售 owner、锁仓代理 owner、真实 SUGAR owner 是三个合约权限，配置为同一钱包时仍需分别操作各合约。代理 owner 的所有权转移采用 `transferOwnership` 后由新 owner `acceptOwnership` 的两步方式。

当前长期测试环境已完成双方绑定、转账授权和开售，不要重新绑定。以下只读命令显示代理实现、owner、每轮计划、额度和托管余额：

```powershell
# 在 sugarContracts 仓库根目录运行
$vestingProxy = '0x386c1161d82F16632375232A1E890814f4D171a0'
pnpm run manage:round-vesting --network baseSepolia --vesting $vestingProxy --action inspect --rpc https://sepolia.base.org
```

时间确定后，为指定轮次设置一次计划。以下只是示例，**本次没有执行；成功执行后普通接口不能改期**。日期按照纽约当地00:00转换，自动处理夏令时。

```powershell
pnpm run manage:round-vesting --network baseSepolia --vesting $vestingProxy --action set-round --round 5 --lock-new-york 2027-01-23 --release-new-york 2027-07-23 --end-new-york 2029-07-23 --rpc https://sepolia.base.org
```

需要暂停或恢复购买时，操作新测试预售；不会删除已售权益：

```powershell
pnpm run manage:fifth-round --network baseSepolia --deployment-id round-vesting-base-sepolia-20261022-v1-frontend-sale --action pause --rpc https://sepolia.base.org
pnpm run manage:fifth-round --network baseSepolia --deployment-id round-vesting-base-sepolia-20261022-v1-frontend-sale --action start --rpc https://sepolia.base.org
```

新部署时的顺序为：部署并原子初始化代理 → 预售 `setVesting(proxy)` → 代理 `setPresale(presale)` → 真实 SUGAR 授予代理转账权限 → 预售 `startRound(5,price)`。预售地址与代理地址的绑定只能进行一次，正式迁移来源的绑定也只能进行一次。完整部署命令见 [部署说明](round-vesting-deployment.md)。

## 6. 前四轮和手动转账地址如何管理

```mermaid
flowchart LR
    CHAIN["固定区块：旧预售购买记录"] --> LIST["核实名单：地址 + 轮次 + 数量"]
    MANUAL["手动预售：转账与付款依据"] --> LIST
    LIST -.-> ADAPTER["正式历史迁移适配器：待实现"]
    OLD["用户旧 SUGAR"] -.->|"未来销毁或锁入，防重复兑换"| ADAPTER
    RESERVE["新 SUGAR 迁移储备"] -.-> ADAPTER
    ADAPTER -.->|"未来：备资后 registerHistorical"| PROXY["代理分轮账本"]
    PROXY --> RECEIPT["登记成功后铸造 pSUGAR"]
```

旧预售直接发放的是旧 SUGAR，不能把它当作本系统的 pSUGAR。当前锁仓不扫描旧币余额，也不能仅凭管理员曾向某地址转账就判定它是预售。实际名单需要：

- 链上预售：固定区块购买记录中的地址、轮次、数量。
- 手动预售：补齐地址、轮次、数量、转账与付款依据，排除赠送、未售库存和重复记录。
- 同地址同轮多笔购买：核实后合并，完整结算一次；不同轮分开登记。

代理只接受绑定适配器的 `registerHistorical`，同一地址同一历史轮只能成功登记一次，且必须已有真实新币备资。旧币兑换的防重复结算由适配器负责；锁仓的防重复领取由分轮账本负责，不能相互替代。

**正式分轮迁移适配器尚未实现接入，真实旧买方及手动名单尚未导入。** 当前测试用 `MockRoundHistoricalSource` 只是合成额度夹具，不核验或销毁旧币，不能用于主网。长期前端测试环境的 `historicalSource` 为零地址。普通旧币的等额兑换也不应直接登记成预售锁仓。

## 7. 如何升级而不更换用户交互地址

```mermaid
flowchart LR
    BEFORE["升级前实现 V1"]
    ADMIN["代理 owner"] -->|"upgradeToAndCall"| PROXY["固定代理地址<br/>资产、计划、额度、已领取记录"]
    PROXY -.->|"原执行目标"| BEFORE
    PROXY -->|"升级后的执行目标"| AFTER["兼容的新实现 V2"]
    PROXY --> RECEIPT["同一个 pSUGAR 地址<br/>issuer 仍为代理"]
```

用户和预售始终使用代理地址。升级改变执行逻辑，不自动迁移资产、不重新铸造 SUGAR，也不重置已领取数量。新实现必须兼容原存储布局；不能重排已有字段、修改字段类型或破坏既有结构。UUPS 接口检查不等于存储布局或业务正确性的保证。

**owner 拥有升级权，因此可以通过新实现改变业务逻辑；普通接口“一次设置后固定”不构成对升级管理员的绝对限制。** 升级管理钱包应明确，主网准备可由多签接管。本次文档整理不执行升级；此前测试网已验证部分领取后的升级和后续领取。

## 8. 地址和前端读取清单

以下是可继续购买的 Base Sepolia 长期测试环境，额度5,000枚，价格$0.75，截止纽约2027-01-23 00:00 EST（UTC05:00，北京时间13:00），截止时刻不包含在购买窗口中。

| 角色 | 地址 |
| --- | --- |
| 新 SUGAR | `0xBf9a1Fe9950FE85fA6FE25B5C156d399Cf3e0Cde` |
| 第5期预售 | `0x55671c41CD4C1f1DbBbD65c8D927B08eBdbcbd49` |
| 锁仓代理，用户交互地址 | `0x386c1161d82F16632375232A1E890814f4D171a0` |
| 当前实现，用户不直接交互 | `0xEf0384030b6e4056fccA8269d95FfB836dca3684` |
| pSUGAR | `0x01f986ECbBd96F3184AC786373108468cF3Fc3F6` |

| 需要显示的内容 | 调用位置与方法 |
| --- | --- |
| 是否允许购买 | 预售 `isRoundOpen()`，不以释放计划是否设置为购买条件 |
| 每轮计划 | 代理 `roundSchedules(round)` |
| 每轮总额度／已领取量 | 代理 `roundAllocations(round,wallet)` / `roundClaimed(round,wallet)` |
| 每轮可领取量 | 代理 `claimableForRound(round,wallet)` |
| 汇总可领取量 | 代理 `claimableAmount(wallet)` |
| 钱包未领取权益总量 | 凭证 `balanceOf(wallet)` |

代理使用 `SugarPresaleVestingUpgradeable` ABI，pSUGAR 使用自己的 ABI；不要对实现地址发送购买或领取交易。完整支付币地址与 ABI 见 [前端配置](frontend/round-vesting.base-sepolia.json) 和 [前端接入说明](frontend/round-vesting.md)。测试交易、源码验证记录及历史接入边界见 [测试报告](reports/round-vesting-base-sepolia-20261022-v1.json) 和 [部署说明](round-vesting-deployment.md)。
