## Historical fifth-round deployments

- On 2026-10-21, `FifthRoundModule` deployed the Base token and presale. The sale was initially closed pending receiver binding. The original `fifth-round.*.json5` parameters used a 50 million token cap on Base and 5,000 on Base Sepolia. The original exclusive close time was 1796101200 (2026-12-01 00:00 in New York). See the [deployment record](../../docs/fifth-round-deployment.md).
- On 2026-10-22, `RoundVestingModule` deployed `sugar-round-vesting-base-v1` using `round-vesting.base.json5`. Separate owner transactions bound the contracts, authorized claims and opened round five. All five schedules were pending at that point. See the [vesting record](../../docs/round-vesting-deployment.md) and [Base addresses](../../docs/frontend/mainnet.md).

Preserve the original parameters and deployment IDs for recovery and verification. Check the continuation contract and its events for the latest sale status.

`presale-receipt.base.draft.json5` and `PresaleReceiptVestingModule` belong to the prior non-upgradeable single-schedule design, retained for its tests and documentation.

The files below belong to other existing or archived deployment entries.

Files:
- `presale-v2.base-sepolia.json5`: Five-round presale + unified legacy/live vesting; replace the two zero-address test stablecoins before deploying
- `presale-v2.base.json5`: Mainnet successor importing paused legacy sales; escrow binding fixes the same historical source and allocation cap. See `docs/presale-v2-deployment.md` for custody migration, prior-claim imports, funding and TRANSFER_ROLE setup
- `sugar-coin.base-sepolia.json5`: SugarCoin deployment parameters for Base Sepolia
- `sugar-price-oracle.base-sepolia.json5`: SugarPriceOracle deployment parameters for Base Sepolia
- `sugar-token.base-sepolia.json5`: SugarToken deployment parameters for Base Sepolia
- `sugar-vesting.base-sepolia.json5`: SugarVesting deployment parameters for Base Sepolia
- `sugar-coin.base.json5`: SugarCoin deployment parameters for Base mainnet
- `sugar-price-oracle.base.json5`: SugarPriceOracle deployment parameters for Base mainnet
- `sugar-token.base.json5`: SugarToken deployment parameters for Base mainnet
- `sugar-vesting.base.json5`: SugarVesting deployment parameters for Base mainnet

Notes:
- Ignition expects bigint values as strings ending with `n`, for example `"1000n"`.
- Generate the SugarVesting Merkle root and claims with `pnpm run generate:vesting-merkle`.
- The generator reads `config/vesting-allocations.json`; copy the example file and replace every address and allocation before running it.
- `amountTokens` is a human-readable token amount string, for example `"1000"` or `"500.5"`; the generator converts it using the configured token decimals.
- The deployment wrapper automatically reads `config/generated/vesting-merkle.json` and injects its root and total allocation into the generated Ignition parameters.
- `defaultAdmin` in SugarPriceOracle/SugarToken and `admin` in SugarVesting are optional; if omitted, the deployer account is used.
- The SugarVesting `admin` receives `DEFAULT_ADMIN_ROLE`, `ROOT_MANAGER_ROLE`, and `PAUSER_ROLE` in the constructor.
- To use a separate root manager or pauser, the admin should grant those roles after deployment.
- `deploy:base-sepolia:sugar-vesting` generates `tgeTimestamp` as the deployment command start time plus 5 minutes.
- The generated parameter file is persisted under `ignition/parameters/generated` so an interrupted Ignition deployment can reuse the same constructor arguments.
- The deployment wrapper validates the token address, admin address, Merkle root, and total allocation before starting Ignition.
- `nativeUsdFeedAddress` should be the official Chainlink ETH/USD feed address for the target network.
- `oracleAddress` in the SugarToken parameters must be the address of the deployed SugarPriceOracle.
- `usdcAddress` in the SugarToken parameters must be the official USDC token address for the target network.
- `usdtAddress` in the SugarToken parameters must be the official USDT token address for the target network.
- `updaterAddress` should normally be your backend hot wallet, not the admin multisig.

Deploy commands:
- `pnpm run deploy:base-sepolia:sugar-coin`
- `pnpm run deploy:base-sepolia:sugar-oracle`
- `pnpm run deploy:base-sepolia:sugar-token`
- `pnpm run deploy:base-sepolia:sugar-vesting`
- `pnpm run deploy:base:sugar-coin`
- `pnpm run deploy:base:sugar-oracle`
- `pnpm run deploy:base:sugar-token`
- `pnpm run deploy:base:sugar-vesting`

Verify commands:
- `pnpm run verify:base-sepolia:sugar-coin`
- `pnpm run verify:base:sugar-coin`
- `pnpm run verify:base:sugar-oracle`
- `pnpm run verify:base-sepolia`
- `pnpm run verify:base-sepolia:sugar-vesting`
