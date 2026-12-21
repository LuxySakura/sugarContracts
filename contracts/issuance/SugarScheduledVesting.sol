// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SugarPresaleVestingUpgradeable} from "../SugarPresaleVestingUpgradeable.sol";
import {SugarFixedSupply} from "./SugarFixedSupply.sol";
import {SugarCalendar} from "./SugarCalendar.sol";
import {HistoricalPresaleAdapter} from "./HistoricalPresaleAdapter.sol";

interface IFormalSale {
    function historyFinal() external view returns (bool);
    function legacySnapshotBlock() external view returns (uint256);
    function saleClosedAt() external view returns (uint256);
    function rounds(uint8 round) external view returns (uint256, uint256, uint256, bool);
    function isRoundOpen() external view returns (bool);
}

/// @notice Fresh proxy only. Pre-TGE this is the canonical pSUGAR book.
/// Formal SUGAR and all five schedules become effective atomically at TGE.
contract SugarScheduledVesting is SugarPresaleVestingUpgradeable {
    using SugarCalendar for uint256;
    using SafeERC20 for IERC20;

    event PresaleReconciled(uint256 indexed tge, uint256 backed, uint256 unsold, address indexed treasury);

    function initialize(address token, address admin, uint256 saleEnd, uint256 fifthCap) external override initializer {
        require(saleEnd == 0 && fifthCap == 50_000_000 ether, "Undated fixed rounds required");
        _initializeVault(token, admin, 0, fifthCap);
    }

    function setRoundSchedule(uint8, uint256, uint256, uint256) public pure override {
        revert("Schedules follow TGE");
    }

    function setPresale(address source) public override {
        require(SugarFixedSupply(address(vestingToken)).presaleVault() == address(this), "Unbound program");
        super.setPresale(source);
    }

    function setHistoricalSource(address source) public override onlyOwner {
        IFormalSale sale = IFormalSale(presale);
        require(presale != address(0) && !sale.historyFinal(), "History already fixed");
        HistoricalPresaleAdapter book = HistoricalPresaleAdapter(source);
        require(book.snapshotSealed(), "Unsealed snapshot");
        uint256 height = sale.legacySnapshotBlock();
        require(height == 0 || book.snapshotBlock() == height, "Snapshot mismatch");
        for (uint8 round = 1; round <= 5; ++round) {
            (, uint256 sold,,) = sale.rounds(round);
            require(book.onlineTotals(round - 1) == sold, "Online sales mismatch");
        }
        super.setHistoricalSource(source);
    }

    function _historicalRoundAllowed(uint8 round) internal view override returns (bool) {
        return round > 0 && round <= 5 && !IFormalSale(presale).historyFinal();
    }

    function _purchasesOpen() internal view override returns (bool) {
        return tgeTimestamp == 0 && IFormalSale(presale).isRoundOpen();
    }

    // The six grants do not exist until TGE. Before then, cap the book by
    // round, and require the issuance contract to designate this sole proxy.
    function _checkFunding() internal view override {
        require(tgeTimestamp == 0 && SugarFixedSupply(address(vestingToken)).presaleVault() == address(this),
            "Registration closed");
    }

    function _releaseDates(uint256 tge) internal pure virtual returns (uint256 cliff, uint256 end) {
        cliff = tge.addMonths(6);
        end = cliff.addMonths(24);
    }

    function onTge() external nonReentrant {
        require(msg.sender == address(vestingToken) && tgeTimestamp == 0, "Only issuance");
        IFormalSale sale = IFormalSale(presale);
        require(presale != address(0) && sale.saleClosedAt() != 0 && sale.historyFinal(), "Close sale first");
        SugarFixedSupply token = SugarFixedSupply(msg.sender);
        uint256 tge = token.tgeTimestamp();
        require(tge == block.timestamp && tge >= sale.saleClosedAt(), "Invalid launch");
        (uint256 cliff, uint256 end) = _releaseDates(tge);
        tgeTimestamp = tge;
        for (uint8 round = 1; round <= 5; ++round) {
            (, uint256 sold,,) = sale.rounds(round);
            require(sold == roundTotalAllocated[round], "Round mismatch");
            _writeSchedule(round, tge, cliff, end);
        }
        uint256 grant = 250_000_000 ether;
        require(vestingToken.balanceOf(address(this)) == grant && receiptToken.totalSupply() == totalAllocated,
            "Presale backing mismatch");
        uint256 unsold = grant - totalAllocated;
        address treasury = token.allocationWallets(uint256(SugarFixedSupply.Group.Treasury));
        if (unsold != 0) vestingToken.safeTransfer(treasury, unsold);
        require(vestingToken.balanceOf(address(this)) == outstandingObligation(), "Escrow mismatch");
        emit PresaleReconciled(tge, totalAllocated, unsold, treasury);
    }
}
