// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IRoundHistoricalVesting {
    function registerHistorical(address beneficiary, uint8 round, uint256 amount) external;
}

/// @notice Test fixture only: no snapshot or old-token redemption. Never bind on mainnet.
contract MockRoundHistoricalSource {
    using SafeERC20 for IERC20;
    address public immutable newToken;
    address public immutable vesting;
    address public immutable admin;

    constructor(address token, address vault) { newToken = token; vesting = vault; admin = msg.sender; }

    function settle(address beneficiary, uint8 round, uint256 amount) external {
        require(msg.sender == admin, "Only fixture admin");
        IERC20(newToken).safeTransfer(vesting, amount);
        IRoundHistoricalVesting(vesting).registerHistorical(beneficiary, round, amount);
    }
}
