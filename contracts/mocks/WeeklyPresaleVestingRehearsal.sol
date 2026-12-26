// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SugarPresaleReceipt} from "../SugarPresaleReceipt.sol";

/// @notice Independent test escrow with six fixed cliffs and funded pSUGAR receipts.
contract WeeklyPresaleVestingRehearsal is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 private constant PHASE_COUNT = 6;

    IERC20 public immutable vestingToken;
    SugarPresaleReceipt public immutable receiptToken;
    uint64[6] public releaseTimes;
    uint256 public outstanding;
    mapping(address => bool) private registered;
    mapping(uint8 => mapping(address => uint256)) public roundAllocations;
    mapping(uint8 => mapping(address => uint256)) public roundClaimed;

    event AllocationRegistered(address indexed beneficiary, uint256 amount);
    event RoundClaimed(address indexed beneficiary, uint8 indexed round, uint256 amount);

    constructor(address token, address admin, uint64[6] memory releaseTimes_) Ownable(admin) {
        require(token.code.length > 0 && IERC20Metadata(token).decimals() == 18, "Invalid token");
        uint64 previous;
        for (uint8 index; index < PHASE_COUNT; index++) {
            uint64 releaseAt = releaseTimes_[index];
            require(releaseAt > previous, "Invalid schedule");
            releaseTimes[index] = releaseAt;
            previous = releaseAt;
        }
        vestingToken = IERC20(token);
        receiptToken = new SugarPresaleReceipt(address(this));
    }

    function register(address beneficiary, uint256[6] calldata amounts) external onlyOwner {
        require(beneficiary != address(0) && !registered[beneficiary], "Invalid or registered beneficiary");
        uint256 total;
        for (uint8 index; index < PHASE_COUNT; index++) {
            roundAllocations[index + 1][beneficiary] = amounts[index];
            total += amounts[index];
        }
        require(total > 0, "Empty allocation");
        require(vestingToken.balanceOf(address(this)) >= outstanding + total, "Allocation not funded");
        registered[beneficiary] = true;
        outstanding += total;
        receiptToken.mint(beneficiary, total);
        emit AllocationRegistered(beneficiary, total);
    }

    function roundSchedules(uint8 round) external view returns (uint256 lockStart, uint256 releaseStart, uint256 releaseEnd, bool configured) {
        uint256 releaseAt = _releaseAt(round);
        return (releaseAt, releaseAt, releaseAt, true);
    }

    function claimableForRound(uint8 round, address beneficiary) public view returns (uint256) {
        if (block.timestamp < _releaseAt(round)) return 0;
        return roundAllocations[round][beneficiary] - roundClaimed[round][beneficiary];
    }

    function claimableAmount(address beneficiary) external view returns (uint256 amount) {
        for (uint8 round = 1; round <= PHASE_COUNT; round++) amount += claimableForRound(round, beneficiary);
    }

    function claimRound(uint8 round) external nonReentrant returns (uint256 amount) {
        amount = _recordClaim(round, msg.sender);
        _deliver(msg.sender, amount);
    }

    function claim() external nonReentrant returns (uint256 amount) {
        for (uint8 round = 1; round <= PHASE_COUNT; round++) amount += _recordClaim(round, msg.sender);
        _deliver(msg.sender, amount);
    }

    function _recordClaim(uint8 round, address beneficiary) private returns (uint256 amount) {
        amount = claimableForRound(round, beneficiary);
        if (amount == 0) return 0;
        roundClaimed[round][beneficiary] += amount;
        emit RoundClaimed(beneficiary, round, amount);
    }

    function _deliver(address beneficiary, uint256 amount) private {
        require(amount > 0, "Nothing to claim");
        outstanding -= amount;
        receiptToken.burn(beneficiary, amount);
        vestingToken.safeTransfer(beneficiary, amount);
    }

    function _releaseAt(uint8 round) private view returns (uint64) {
        require(round >= 1 && round <= PHASE_COUNT, "Invalid round");
        return releaseTimes[round - 1];
    }
}
