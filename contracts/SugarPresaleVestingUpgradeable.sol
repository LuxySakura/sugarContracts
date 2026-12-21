// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SugarPresaleReceipt} from "./SugarPresaleReceipt.sol";

interface IRoundPresale {
    function saleToken() external view returns (address);
    function vesting() external view returns (address);
    function rounds(uint8 round) external view returns (uint256, uint256, uint256, bool);
    function roundWindows(uint8 round) external view returns (uint256, uint256);
}

interface IHistoricalRoundSource {
    function newToken() external view returns (address);
    function vesting() external view returns (address);
}

/// @notice Fixed proxy custody with independent round schedules and wallet-visible receipts.
contract SugarPresaleVestingUpgradeable is Ownable2StepUpgradeable, UUPSUpgradeable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Schedule { uint256 lockStart; uint256 releaseStart; uint256 releaseEnd; bool configured; }

    // Upgrade storage: append fields only; never reorder these fields or change their types.
    IERC20 public vestingToken;
    SugarPresaleReceipt public receiptToken;
    uint256 public tgeTimestamp;
    uint256 public FIFTH_CAP;
    address public presale;
    address public historicalSource;
    uint256 public totalAllocated;
    uint256 public totalClaimed;
    mapping(uint8 => Schedule) public roundSchedules;
    mapping(uint8 => mapping(address => uint256)) public roundAllocations;
    mapping(uint8 => mapping(address => uint256)) public roundClaimed;
    mapping(uint8 => mapping(address => bool)) public historicalRegistered;
    mapping(uint8 => uint256) public roundTotalAllocated;
    mapping(address => uint256) public allocations;
    mapping(address => uint256) public claimedAmounts;

    event ReceiptCreated(address indexed receipt);
    event PresaleBound(address indexed presale);
    event HistoricalSourceBound(address indexed source);
    event RoundScheduleSet(uint8 indexed round, uint256 lockStart, uint256 releaseStart, uint256 releaseEnd);
    event AllocationRegistered(address indexed beneficiary, uint8 indexed round, uint256 amount);
    event RoundClaimed(address indexed beneficiary, uint8 indexed round, uint256 amount);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() { _disableInitializers(); }

    function initialize(address token, address admin, uint256 saleEnd, uint256 fifthCap) external virtual initializer {
        require(saleEnd > 0 && fifthCap > 0, "Invalid configuration");
        _initializeVault(token, admin, saleEnd, fifthCap);
    }

    function _initializeVault(address token, address admin, uint256 saleEnd, uint256 fifthCap) internal onlyInitializing {
        require(token.code.length > 0 && IERC20Metadata(token).decimals() == 18, "Invalid token");
        __Ownable_init(admin);
        __Ownable2Step_init();
        vestingToken = IERC20(token);
        tgeTimestamp = saleEnd;
        FIFTH_CAP = fifthCap;
        receiptToken = new SugarPresaleReceipt(address(this));
        emit ReceiptCreated(address(receiptToken));
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    function roundCap(uint8 round) public view returns (uint256) {
        _validateRound(round);
        return round == 5 ? FIFTH_CAP : 50_000_000 ether;
    }

    /// @notice Each round stays pending until its owner-configured schedule is fixed once.
    function setRoundSchedule(uint8 round, uint256 lockStart, uint256 releaseStart, uint256 releaseEnd) public virtual onlyOwner {
        _validateRound(round);
        require(!roundSchedules[round].configured, "Round schedule already set");
        require(lockStart >= _earliestLockStart(round) && releaseStart >= lockStart && releaseEnd >= releaseStart, "Invalid schedule");
        _writeSchedule(round, lockStart, releaseStart, releaseEnd);
    }

    function _writeSchedule(uint8 round, uint256 lockStart, uint256 releaseStart, uint256 releaseEnd) internal {
        roundSchedules[round] = Schedule(lockStart, releaseStart, releaseEnd, true);
        emit RoundScheduleSet(round, lockStart, releaseStart, releaseEnd);
    }

    function _earliestLockStart(uint8) internal view virtual returns (uint256) {
        return tgeTimestamp;
    }

    function setPresale(address source_) public virtual onlyOwner {
        require(presale == address(0), "Presale already bound");
        require(source_.code.length > 0, "Invalid presale");
        IRoundPresale source = IRoundPresale(source_);
        require(source.saleToken() == address(vestingToken) && source.vesting() == address(this), "Presale mismatch");
        (,, uint256 cap,) = source.rounds(5);
        (, uint256 end) = source.roundWindows(5);
        require(cap == FIFTH_CAP && end == tgeTimestamp, "Presale configuration mismatch");
        presale = source_;
        emit PresaleBound(source_);
    }

    /// @notice A separate adapter must reconcile snapshot quotas and consume old-token rights.
    function setHistoricalSource(address source_) public virtual onlyOwner {
        require(historicalSource == address(0), "Historical source already bound");
        require(source_.code.length > 0, "Invalid historical source");
        IHistoricalRoundSource source = IHistoricalRoundSource(source_);
        require(source.newToken() == address(vestingToken) && source.vesting() == address(this), "Historical source mismatch");
        historicalSource = source_;
        emit HistoricalSourceBound(source_);
    }

    function registerPurchase(address beneficiary, uint8 round, uint256 amount) external {
        require(msg.sender == presale, "Only presale");
        require(round == 5 && _purchasesOpen(), "Purchases closed");
        _register(beneficiary, round, amount);
    }

    function _purchasesOpen() internal view virtual returns (bool) {
        return block.timestamp < tgeTimestamp;
    }

    /// @notice One fully funded settlement per historical wallet/round; combine manual sales before settlement.
    function registerHistorical(address beneficiary, uint8 round, uint256 amount) external {
        require(msg.sender == historicalSource, "Only historical source");
        require(_historicalRoundAllowed(round), "Invalid historical round");
        require(!historicalRegistered[round][beneficiary], "Historical allocation already registered");
        historicalRegistered[round][beneficiary] = true;
        _register(beneficiary, round, amount);
    }

    function _historicalRoundAllowed(uint8 round) internal view virtual returns (bool) {
        return round >= 1 && round <= 4;
    }

    function _checkFunding() internal view virtual {
        require(vestingToken.balanceOf(address(this)) >= outstandingObligation(), "Allocation not funded");
    }

    function _register(address beneficiary, uint8 round, uint256 amount) private {
        require(beneficiary != address(0) && amount > 0, "Invalid allocation");
        roundTotalAllocated[round] += amount;
        require(roundTotalAllocated[round] <= roundCap(round), "Round cap exceeded");
        roundAllocations[round][beneficiary] += amount;
        allocations[beneficiary] += amount;
        totalAllocated += amount;
        _checkFunding();
        receiptToken.mint(beneficiary, amount);
        emit AllocationRegistered(beneficiary, round, amount);
    }

    function outstandingObligation() public view returns (uint256) { return totalAllocated - totalClaimed; }

    function vestedForRound(uint8 round, address beneficiary) public view returns (uint256) {
        _validateRound(round);
        Schedule storage schedule = roundSchedules[round];
        if (!schedule.configured || block.timestamp < schedule.releaseStart) return 0;
        uint256 amount = roundAllocations[round][beneficiary];
        if (block.timestamp >= schedule.releaseEnd) return amount;
        return Math.mulDiv(amount, block.timestamp - schedule.releaseStart, schedule.releaseEnd - schedule.releaseStart);
    }

    function claimableForRound(uint8 round, address beneficiary) public view returns (uint256) {
        return vestedForRound(round, beneficiary) - roundClaimed[round][beneficiary];
    }

    function claimableAmount(address beneficiary) external view returns (uint256 amount) {
        for (uint8 round = 1; round <= 5; round++) amount += claimableForRound(round, beneficiary);
    }

    function claimRound(uint8 round) external nonReentrant returns (uint256 amount) {
        _validateRound(round);
        require(roundSchedules[round].configured, "Release schedule not set");
        amount = _recordClaim(round, msg.sender);
        _deliver(msg.sender, amount);
    }

    /// @notice Claim configured rounds together; pending rounds do not block other rounds.
    function claim() external nonReentrant returns (uint256 amount) {
        for (uint8 round = 1; round <= 5; round++) amount += _recordClaim(round, msg.sender);
        _deliver(msg.sender, amount);
    }

    function _recordClaim(uint8 round, address beneficiary) private returns (uint256 amount) {
        amount = claimableForRound(round, beneficiary);
        if (amount == 0) return 0;
        roundClaimed[round][beneficiary] += amount;
        claimedAmounts[beneficiary] += amount;
        totalClaimed += amount;
        emit RoundClaimed(beneficiary, round, amount);
    }

    function _deliver(address beneficiary, uint256 amount) private {
        require(amount > 0, "Nothing to claim");
        receiptToken.burn(beneficiary, amount);
        vestingToken.safeTransfer(beneficiary, amount);
    }

    function _validateRound(uint8 round) private pure { require(round >= 1 && round <= 5, "Invalid round"); }
}
