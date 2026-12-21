// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {SugarCalendar} from "./SugarCalendar.sol";
import {SugarPresaleVestingUpgradeable, IRoundPresale} from "../SugarPresaleVestingUpgradeable.sol";
import {PresaleV2Continuation} from "../PresaleV2Continuation.sol";

/// @notice Legacy calendar helper. New formal proxies set their own five
/// schedules at TGE and only use matches() for read-only inspection.
contract SugarPresaleSchedule {
    using SugarCalendar for uint256;

    uint256 public immutable tgeTimestamp;
    uint256 public immutable releaseStart;
    uint256 public immutable releaseEnd;

    constructor(uint64 tge) {
        require(tge != 0, "Missing TGE");
        tgeTimestamp = tge;
        releaseStart = uint256(tge).addMonths(6);
        releaseEnd = releaseStart.addMonths(24);
    }

    /// @dev A scheduled sale can be configured in advance. An open-ended sale
    /// must already have an irreversible closing event before it can be scheduled.
    function callsFor(SugarPresaleVestingUpgradeable vault) external view returns (bytes[5] memory calls) {
        require(vault.tgeTimestamp() != 0, "Undated program");
        address sale = vault.presale();
        require(sale != address(0), "Missing sale");
        (, uint256 cutoff) = IRoundPresale(sale).roundWindows(5);
        if (cutoff == 0) cutoff = PresaleV2Continuation(sale).saleClosedAt();
        require(cutoff != 0 && cutoff <= tgeTimestamp && vault.tgeTimestamp() <= tgeTimestamp, "Sale timing");
        for (uint8 round = 1; round <= 5; ++round) {
            (,,, bool configured) = vault.roundSchedules(round);
            require(!configured, "Schedule already set");
            calls[round - 1] = abi.encodeCall(vault.setRoundSchedule, (round, tgeTimestamp, releaseStart, releaseEnd));
        }
    }

    function matches(SugarPresaleVestingUpgradeable vault) external view returns (bool) {
        for (uint8 round = 1; round <= 5; ++round) {
            (uint256 start, uint256 cliff, uint256 end, bool configured) = vault.roundSchedules(round);
            if (!configured || start != tgeTimestamp || cliff != releaseStart || end != releaseEnd) return false;
        }
        return true;
    }
}
