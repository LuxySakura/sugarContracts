// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPresaleAllocationSource} from "../interfaces/IPresaleAllocationSource.sol";
import {SugarPresaleReceipt} from "../SugarPresaleReceipt.sol";

interface IWindowedPresale is IPresaleAllocationSource {
    function roundWindows(uint8 round) external view returns (uint256 startTime, uint256 endTime);
}

interface IMigrationSource {
    function newToken() external view returns (address);
    function vesting() external view returns (address);
    function presale() external view returns (address);
    function historicalCap() external view returns (uint256);
}

/// @notice Escrows only presale rights in the new asset; ordinary token conversions stay outside.
contract SugarPresaleVesting is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    uint256 public immutable TOTAL_CAP;
    uint256 public immutable FIFTH_CAP;
    IERC20 public immutable vestingToken;
    SugarPresaleReceipt public immutable receiptToken;
    uint256 public immutable tgeTimestamp;
    uint256 public cliffEndTimestamp;
    uint256 public vestingEndTimestamp;
    bool public releaseScheduleConfigured;
    address public presale;
    address public migration;
    uint256 public totalHistoricalAllocated;
    uint256 public totalPurchased;
    uint256 public totalAllocated;
    uint256 public totalClaimed;
    mapping(address => uint256) public allocations;
    mapping(address => uint256) public historicalAllocations;
    mapping(address => uint256) public purchasedAllocations;
    mapping(address => uint256) public claimedAmounts;

    event SourcesBound(address indexed presale, address indexed migration);
    event PresaleBound(address indexed presale);
    event MigrationBound(address indexed migration);
    event ReceiptCreated(address indexed receipt);
    event ReleaseScheduleSet(uint256 cliffEnd, uint256 end);
    event AllocationRegistered(address indexed beneficiary, uint256 amount, bool historical);
    event TokensClaimed(address indexed beneficiary, uint256 amount);

    constructor(address token, address admin, uint256 tge, uint256 cliffEnd, uint256 end, uint256 fifthRoundCap) Ownable(admin) {
        require(token.code.length > 0, "Invalid token");
        require(tge > 0, "Invalid schedule");
        require(fifthRoundCap > 0, "Invalid fifth round cap");
        FIFTH_CAP = fifthRoundCap;
        TOTAL_CAP = 200_000_000 ether + fifthRoundCap;
        vestingToken = IERC20(token);
        tgeTimestamp = tge;
        // Zero dates leave release pending without blocking funded receipt issuance.
        if (cliffEnd != 0 || end != 0) _setReleaseSchedule(cliffEnd, end);
        receiptToken = new SugarPresaleReceipt(address(this));
        emit ReceiptCreated(address(receiptToken));
    }

    /// @notice Set the release schedule once, before or after receipts have been issued.
    function setReleaseSchedule(uint256 cliffEnd, uint256 end) external onlyOwner {
        require(!releaseScheduleConfigured, "Release schedule already set");
        _setReleaseSchedule(cliffEnd, end);
    }

    function _setReleaseSchedule(uint256 cliffEnd, uint256 end) private {
        require(cliffEnd >= tgeTimestamp && end >= cliffEnd, "Invalid schedule");
        cliffEndTimestamp = cliffEnd;
        vestingEndTimestamp = end;
        releaseScheduleConfigured = true;
        emit ReleaseScheduleSet(cliffEnd, end);
    }

    /// @notice The fifth round can operate before a historical migration source exists.
    function setPresale(address presale_) external onlyOwner { _setPresale(presale_); }

    function _setPresale(address presale_) private {
        require(presale == address(0), "Sources already bound");
        require(presale_.code.length > 0, "Invalid presale");
        IWindowedPresale source = IWindowedPresale(presale_);
        require(source.saleToken() == address(vestingToken), "Source token mismatch");
        require(source.vesting() == address(this), "Source escrow mismatch");
        (,, uint256 fifthCap,) = source.rounds(5);
        require(fifthCap == FIFTH_CAP, "Fifth cap mismatch");
        (, uint256 end) = source.roundWindows(5);
        require(end == tgeTimestamp, "TGE must follow sale");
        presale = presale_;
        emit PresaleBound(presale_);
    }

    function setMigration(address migration_) external onlyOwner { _setMigration(migration_); }

    function _setMigration(address migration_) private {
        require(presale != address(0), "Bind presale first");
        require(migration == address(0), "Migration already bound");
        IMigrationSource converter = IMigrationSource(migration_);
        require(converter.newToken() == address(vestingToken), "Source token mismatch");
        require(converter.vesting() == address(this), "Source escrow mismatch");
        require(converter.presale() == presale, "Bind migration first");
        require(converter.historicalCap() <= 200_000_000 ether, "Historical cap exceeded");
        migration = migration_;
        emit MigrationBound(migration_);
    }

    function setSources(address presale_, address migration_) external onlyOwner {
        _setPresale(presale_);
        _setMigration(migration_);
        emit SourcesBound(presale_, migration_);
    }

    function registerPurchase(address beneficiary, uint8 round, uint256 amount) external {
        require(msg.sender == presale, "Only presale");
        require(round == 5, "Historical round");
        require(block.timestamp < tgeTimestamp, "Purchases closed");
        totalPurchased += amount;
        require(totalPurchased <= FIFTH_CAP, "Fifth cap exceeded");
        purchasedAllocations[beneficiary] += amount;
        _register(beneficiary, amount, false);
    }

    // A late conversion retains the same fixed schedule, including after cliff or full release.
    function registerMigration(address beneficiary, uint256 amount) external {
        require(msg.sender == migration, "Only migration");
        totalHistoricalAllocated += amount;
        require(totalHistoricalAllocated <= 200_000_000 ether && totalHistoricalAllocated <= historicalCap(),
            "Historical cap exceeded");
        historicalAllocations[beneficiary] += amount;
        _register(beneficiary, amount, true);
    }

    function _register(address beneficiary, uint256 amount, bool historical) private {
        require(beneficiary != address(0) && amount > 0, "Invalid allocation");
        allocations[beneficiary] += amount;
        totalAllocated += amount;
        require(totalAllocated <= TOTAL_CAP, "Total cap exceeded");
        require(vestingToken.balanceOf(address(this)) >= outstandingObligation(), "Allocation not funded");
        receiptToken.mint(beneficiary, amount);
        emit AllocationRegistered(beneficiary, amount, historical);
    }

    function outstandingObligation() public view returns (uint256) { return totalAllocated - totalClaimed; }

    function historicalCap() public view returns (uint256) {
        return migration == address(0) ? 0 : IMigrationSource(migration).historicalCap();
    }

    function vestedAmount(address beneficiary) public view returns (uint256) {
        if (!releaseScheduleConfigured || block.timestamp < cliffEndTimestamp) return 0;
        if (block.timestamp >= vestingEndTimestamp) return allocations[beneficiary];
        return Math.mulDiv(allocations[beneficiary], block.timestamp - cliffEndTimestamp,
            vestingEndTimestamp - cliffEndTimestamp);
    }

    function claimableAmount(address beneficiary) public view returns (uint256) {
        return vestedAmount(beneficiary) - claimedAmounts[beneficiary];
    }

    function claim() external nonReentrant returns (uint256 amount) {
        require(releaseScheduleConfigured, "Release schedule not set");
        amount = claimableAmount(msg.sender);
        require(amount > 0, "Nothing to claim");
        claimedAmounts[msg.sender] += amount;
        totalClaimed += amount;
        receiptToken.burn(msg.sender, amount);
        vestingToken.safeTransfer(msg.sender, amount);
        emit TokensClaimed(msg.sender, amount);
    }
}
