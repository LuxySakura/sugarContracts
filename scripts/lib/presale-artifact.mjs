import {existsSync, readFileSync} from "node:fs";
import {join} from "node:path";

// Historic deployments still use the single-schedule escrows and their adapter.
export function presaleArtifact(name) {
  for (const folder of ["", "legacy", "mocks"]) {
    const path = join("artifacts", "contracts", folder, name + ".sol", name + ".json");
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  }
  throw new Error("Missing presale artifact: " + name + ". Build the contracts first.");
}
