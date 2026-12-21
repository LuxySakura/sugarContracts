// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {PresaleV2} from "./PresaleV2.sol";
import {PresaleV2Continuation} from "./PresaleV2Continuation.sol";
import {SugarPresaleVestingUpgradeable} from "./SugarPresaleVestingUpgradeable.sol";

/// @notice UUPS upgrade that accepts round-five purchases from a single open-ended successor.
contract SugarPresaleVestingContinuation is SugarPresaleVestingUpgradeable {
    bool public continuationActive;

    function activateContinuation(PresaleV2Continuation next) external onlyOwner {
        require(!continuationActive && !roundSchedules[5].configured, "Continuation unavailable");
        require(presale != address(0) && address(next).code.length != 0, "Invalid presale");
        require(
            address(next.previousRoundFiveSale()) == presale && address(next.saleToken()) == address(vestingToken)
                && address(next.vesting()) == address(this) && next.FIFTH_CAP() == FIFTH_CAP,
            "Presale mismatch"
        );
        PresaleV2 previous = PresaleV2(presale);
        require(!previous.isRoundOpen(), "Close previous presale first");
        (, uint256 sold,,) = previous.rounds(5);
        require(sold == roundTotalAllocated[5], "Round allocation mismatch");

        presale = address(next);
        continuationActive = true;
        emit PresaleBound(presale);
    }

    function _earliestLockStart(uint8 round) internal view override returns (uint256) {
        if (!continuationActive || round != 5) return super._earliestLockStart(round);
        uint256 closedAt = PresaleV2Continuation(presale).saleClosedAt();
        require(closedAt != 0, "Close presale before scheduling");
        return closedAt;
    }

    function _purchasesOpen() internal view override returns (bool) {
        if (!continuationActive) return super._purchasesOpen();
        return PresaleV2Continuation(presale).saleClosedAt() == 0;
    }
}
