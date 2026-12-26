import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const DEPLOYMENT_ID = "sugar-vesting-base-sepolia-v2";
const FUTURE_ID = "SugarVestingModule#SugarVesting";
const CONTRACT_NAME = "project/contracts/SugarVesting.sol:SugarVesting";
const CHAIN_ID = "84532";

const root = process.cwd();
const deploymentPath = join(root, "ignition", "deployments", DEPLOYMENT_ID);

function readEnvValue(name) {
  const contents = readFileSync(join(root, ".env"), "utf8");
  const line = contents
    .split(/\r?\n/)
    .find((entry) => entry.startsWith(`${name}=`));

  if (line === undefined) {
    throw new Error(`${name} is missing from .env`);
  }

  const value = line.slice(name.length + 1).trim();
  if (value.length === 0) {
    throw new Error(`${name} is empty in .env`);
  }

  return value;
}

const deployedAddresses = JSON.parse(
  readFileSync(join(deploymentPath, "deployed_addresses.json"), "utf8"),
);
const contractAddress = deployedAddresses[FUTURE_ID];
if (typeof contractAddress !== "string") {
  throw new Error(`Missing deployed address for ${FUTURE_ID}`);
}

const artifact = JSON.parse(
  readFileSync(
    join(deploymentPath, "artifacts", `${FUTURE_ID}.json`),
    "utf8",
  ),
);

const journalEntries = readFileSync(
  join(deploymentPath, "journal.jsonl"),
  "utf8",
)
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));
const interaction = journalEntries.find(
  (entry) =>
    entry.type === "NETWORK_INTERACTION_REQUEST" &&
    entry.futureId === FUTURE_ID,
);

const deploymentData = interaction?.networkInteraction?.data;
if (
  typeof deploymentData !== "string" ||
  typeof artifact.bytecode !== "string" ||
  !deploymentData.startsWith(artifact.bytecode)
) {
  throw new Error("Unable to recover constructor arguments from Ignition");
}

const constructorArguments = deploymentData.slice(artifact.bytecode.length);
const buildInfoDirectory = join(deploymentPath, "build-info");
const buildInfoFile = readdirSync(buildInfoDirectory).find((file) =>
  file.endsWith(".json"),
);
if (buildInfoFile === undefined) {
  throw new Error(`Missing build-info for ${DEPLOYMENT_ID}`);
}

const buildInfo = JSON.parse(
  readFileSync(join(buildInfoDirectory, buildInfoFile), "utf8"),
);
const temporaryDirectory = mkdtempSync(
  join(tmpdir(), "sugar-vesting-verify-"),
);
const compilerInputPath = join(temporaryDirectory, "compiler-input.json");

try {
  writeFileSync(
    compilerInputPath,
    JSON.stringify(buildInfo.input),
    "utf8",
  );

  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      join(root, "scripts", "verifyEtherscanV2.ps1"),
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        ETHERSCAN_API_KEY: readEnvValue("BASESCAN_API_KEY"),
        VERIFY_CHAIN_ID: CHAIN_ID,
        VERIFY_CONTRACT_ADDRESS: contractAddress,
        VERIFY_CONTRACT_NAME: CONTRACT_NAME,
        VERIFY_COMPILER_VERSION: `v${buildInfo.solcLongVersion}`,
        VERIFY_CONSTRUCTOR_ARGUMENTS: constructorArguments,
        VERIFY_COMPILER_INPUT_PATH: compilerInputPath,
      },
    },
  );

  if (result.error !== undefined) {
    throw result.error;
  }

  process.exitCode = result.status ?? 1;
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
