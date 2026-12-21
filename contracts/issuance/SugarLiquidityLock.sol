// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SugarCalendar} from "./SugarCalendar.sol";

/// @notice A single ERC-20 LP receipt deposit with a fixed recipient and a
/// twelve-calendar-month term measured from the actual deposit.
contract SugarLiquidityLock is ReentrancyGuard {
    using SafeERC20 for IERC20;
    using SugarCalendar for uint256;

    IERC20 public immutable lp;
    address public immutable depositor;
    address public immutable beneficiary;
    uint256 public unlockAt;
    uint256 public locked;
    event Deposited(uint256 amount, uint256 unlockAt);
    event Released(address indexed beneficiary, uint256 amount);

    constructor(IERC20 lp_, address beneficiary_) {
        require(address(lp_).code.length != 0 && beneficiary_ != address(0)
            && beneficiary_ != address(this), "Invalid lock");
        lp = lp_;
        depositor = msg.sender;
        beneficiary = beneficiary_;
    }

    function lock(uint256 amount) external nonReentrant {
        require(msg.sender == depositor && amount != 0 && unlockAt == 0, "Unavailable deposit");
        unlockAt = block.timestamp.addMonths(12);
        locked = amount;
        uint256 beforeBalance = lp.balanceOf(address(this));
        lp.safeTransferFrom(msg.sender, address(this), amount);
        require(lp.balanceOf(address(this)) == beforeBalance + amount, "LP deposit mismatch");
        emit Deposited(amount, unlockAt);
    }

    function release() external nonReentrant {
        uint256 amount = locked;
        require(amount != 0 && block.timestamp >= unlockAt, "Unavailable liquidity");
        locked = 0;
        lp.safeTransfer(beneficiary, amount);
        emit Released(beneficiary, amount);
    }
}
