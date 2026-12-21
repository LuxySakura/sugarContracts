// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SugarFixedSupply} from "../issuance/SugarFixedSupply.sol";
import {SugarScheduledVesting} from "../issuance/SugarScheduledVesting.sol";
import {SugarLockPool} from "../distribution/SugarLockPool.sol";
import {QuarterlyDividendDistributor} from "../distribution/QuarterlyDividendDistributor.sol";
import {RehearsalOnly} from "./SweetRehearsal.sol";

/// @dev Fixed intervals for manual web rehearsals, separate from the scripted seconds-long run.
contract WebScheduledVesting is RehearsalOnly, SugarScheduledVesting {
    uint256 public constant CLIFF_SECONDS = 2 minutes;
    uint256 public constant RELEASE_SECONDS = 8 minutes;

    function _releaseDates(uint256 tge) internal pure override returns (uint256 cliff, uint256 end) {
        cliff = tge + CLIFF_SECONDS;
        end = cliff + RELEASE_SECONDS;
    }
}

contract WebLockPool is RehearsalOnly, SugarLockPool {
    constructor(IERC20 equity) SugarLockPool(equity, 3 minutes) {
        require(address(equity).code.length != 0, "Missing SUGAR");
    }
}

contract WebDistributor is RehearsalOnly, QuarterlyDividendDistributor {
    uint64 public constant PERIOD_SECONDS = 4 minutes;

    constructor(IERC20Metadata usd, SugarFixedSupply equity_, address admin_, address finance_, address publisher_)
        QuarterlyDividendDistributor(usd, equity_, admin_, finance_, publisher_) {}

    function _firstDay(uint64 effective) internal pure override returns (uint64) {
        return effective;
    }

    function _periodEnd(uint64 starts) internal pure override returns (uint64) {
        return starts + PERIOD_SECONDS;
    }
}
