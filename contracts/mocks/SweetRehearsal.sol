// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SugarFixedSupply} from "../issuance/SugarFixedSupply.sol";
import {SugarScheduledVesting} from "../issuance/SugarScheduledVesting.sol";
import {SugarLockPool} from "../distribution/SugarLockPool.sol";
import {QuarterlyDividendDistributor} from "../distribution/QuarterlyDividendDistributor.sol";

/// @dev Short fixed intervals for isolated rehearsals. No clock or duration setters.
abstract contract RehearsalOnly {
    constructor() {
        require(block.chainid == 84532 || block.chainid == 31337, "Rehearsal network only");
    }
}

contract RehearsalScheduledVesting is RehearsalOnly, SugarScheduledVesting {
    function _releaseDates(uint256 tge) internal pure override returns (uint256, uint256) {
        return (tge + 30 seconds, tge + 90 seconds);
    }
}

// Same implementation as SugarOfficialLockPool with a shorter immutable duration.
contract RehearsalLockPool is RehearsalOnly, SugarLockPool {
    constructor(IERC20 equity) SugarLockPool(equity, 30 seconds) {
        require(address(equity).code.length != 0, "Missing SUGAR");
    }
}

contract RehearsalDistributor is RehearsalOnly, QuarterlyDividendDistributor {
    constructor(IERC20Metadata usd, SugarFixedSupply equity_, address admin_, address finance_, address publisher_)
        QuarterlyDividendDistributor(usd, equity_, admin_, finance_, publisher_) {}

    function _firstDay(uint64 effective) internal pure override returns (uint64) {
        return effective;
    }

    function _periodEnd(uint64 starts) internal pure override returns (uint64) {
        return starts + 60 seconds;
    }
}
