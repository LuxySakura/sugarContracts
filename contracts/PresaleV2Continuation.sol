// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {PresaleV2} from "./PresaleV2.sol";

/// @notice Continues round five at its existing price and aggregate cap until permanently closed.
contract PresaleV2Continuation is PresaleV2 {
    PresaleV2 public immutable previousRoundFiveSale;
    uint256 public saleClosedAt;

    event SaleClosed(uint256 closedAt);

    constructor(PresaleV2 previous, address admin)
        PresaleV2(
            address(previous.saleToken()), address(previous.usdt()), address(previous.usdc()),
            address(previous.priceFeed()), address(0), _legacySnapshot(previous), admin,
            previous.maxEthPriceAge(), _roundConfigs(previous), previous.FIFTH_CAP()
        )
    {
        previousRoundFiveSale = previous;
        vesting = previous.vesting();
        require(address(vesting) != address(0), "Previous vesting missing");
        // A zero endTime denotes an open-ended window for clients reading roundWindows(5).
        roundWindows[5].endTime = 0;
        emit VestingBound(address(vesting));
    }

    function startRound(uint8 round, uint256 price) public override onlyOwner {
        require(!rounds[5].isActive, "Round already open");
        (, uint256 sold,,) = previousRoundFiveSale.rounds(5);
        require(sold < FIFTH_CAP, "Round sold out");
        rounds[5].totalSold = sold;
        totalTokensSold = legacyTokensSold + sold;
        super.startRound(round, price);
    }

    /// @notice Irreversibly closes purchases so that a unified round-five schedule can be set.
    function pauseRound() public override onlyOwner {
        require(rounds[5].isActive, "Round not open");
        saleClosedAt = block.timestamp;
        super.pauseRound();
        emit SaleClosed(saleClosedAt);
    }

    function _roundHasEnded(uint8 round) internal view override returns (bool) {
        return round == 5 ? saleClosedAt != 0 : super._roundHasEnded(round);
    }

    function _roundConfigs(PresaleV2 previous) private view returns (RoundConfig[5] memory configs) {
        for (uint8 round = 1; round <= 5; ++round) {
            (uint256 price,,,) = previous.rounds(round);
            (uint256 startTime, uint256 endTime) = previous.roundWindows(round);
            configs[round - 1] = RoundConfig(price, startTime, endTime);
        }
    }

    function _legacySnapshot(PresaleV2 previous) private view returns (LegacySnapshot memory snapshot) {
        snapshot.source = previous.previousPresale();
        snapshot.chainId = previous.legacySnapshotChainId();
        snapshot.blockNumber = previous.legacySnapshotBlock();
        for (uint8 round = 1; round <= 4; ++round) {
            (, snapshot.soldByRound[round - 1],,) = previous.rounds(round);
        }
    }
}
