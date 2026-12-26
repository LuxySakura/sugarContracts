// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice Configuration needed to bind the unified escrow to a presale.
interface IPresaleAllocationSource {
    function rounds(uint8 round) external view returns (uint256 price, uint256 sold, uint256 cap, bool active);
    function saleToken() external view returns (address);
    function vesting() external view returns (address);
    function previousPresale() external view returns (address);
    function legacyTokensSold() external view returns (uint256);
    function legacySnapshotChainId() external view returns (uint256);
    function legacySnapshotBlock() external view returns (uint256);
}
