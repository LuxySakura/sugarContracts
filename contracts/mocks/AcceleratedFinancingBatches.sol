// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FinancingBatches} from "../finance/FinancingBatches.sol";

/// @notice Test-only rehearsal. One minute represents one interest day.
contract AcceleratedFinancingBatches is FinancingBatches {
    uint256 public constant SIMULATED_DAY = 60 seconds;

    constructor(IERC20 cash, uint256 limit, address governance, address issuer, address finance)
        FinancingBatches(cash, limit, governance, issuer, finance)
    {
        require(block.chainid == 84532 || block.chainid == 31337, "Test networks only");
    }

    function _interestDay() internal pure override returns (uint256) { return SIMULATED_DAY; }
}
