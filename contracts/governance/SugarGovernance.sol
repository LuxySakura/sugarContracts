// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @notice Bootstrap with two independent authorities and no deployer override.
/// Subsequent changes to roles and delay must go through the timelock itself.
contract SugarGovernance is TimelockController {
    constructor(uint256 delay, address proposer, address executor)
        TimelockController(delay, _one(proposer), _one(executor), address(0))
    {
        require(delay != 0 && proposer != executor, "Separate roles and delay required");
    }

    function _one(address account) private pure returns (address[] memory members) {
        require(account != address(0), "Missing authority");
        members = new address[](1);
        members[0] = account;
    }

    function updateDelay(uint256 delay) public override {
        require(delay != 0, "Delay required");
        super.updateDelay(delay);
    }
}
