// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

interface IPresaleVesting {
    function vestingToken() external view returns (address);
    function tgeTimestamp() external view returns (uint256);
    function presale() external view returns (address);
    function registerPurchase(address beneficiary, uint8 round, uint256 amount) external;
}

interface IMigrationVesting is IPresaleVesting {
    function migration() external view returns (address);
    function registerMigration(address beneficiary, uint256 amount) external;
}
