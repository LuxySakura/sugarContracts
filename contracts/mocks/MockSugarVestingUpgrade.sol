// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {SugarPresaleVestingUpgradeable} from "../SugarPresaleVestingUpgradeable.sol";

/// @notice Test fixture appending state to prove an upgrade preserves live balances and claims.
contract MockSugarVestingUpgrade is SugarPresaleVestingUpgradeable {
    uint256 public upgradeMarker;

    function initializeV2(uint256 marker) external reinitializer(2) onlyOwner { upgradeMarker = marker; }
}
