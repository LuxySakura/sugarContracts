// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SugarLockPool} from "./SugarLockPool.sol";

/// @notice For the fixed-supply, exact-transfer SUGAR token. Maturity permits
/// withdrawal; only the Withdrawn event ends a position's eligibility.
contract SugarOfficialLockPool is SugarLockPool {
    constructor(IERC20 equity) SugarLockPool(equity, 180 days) {
        require(address(equity).code.length != 0, "Missing SUGAR");
    }
}
