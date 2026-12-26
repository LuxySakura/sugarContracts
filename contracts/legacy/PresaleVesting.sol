// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPresaleAllocationSource} from "../interfaces/IPresaleAllocationSource.sol";

/// @notice One funded escrow for legacy rounds 1-4 and live presale purchases.
contract PresaleVesting is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant TOTAL_CAP = 250_000_000 ether;
    uint256 public constant ROUND_FIVE_CAP = 50_000_000 ether;
    IERC20 public immutable vestingToken;
    uint256 public immutable tgeTimestamp;
    uint256 public immutable cliffEndTimestamp;
    uint256 public immutable vestingEndTimestamp;
    address public presale;
    address public previousPresale;
    uint256 public legacySnapshotChainId;
    uint256 public legacySnapshotBlock;
    uint256 public legacyAllocationCap;
    uint256 public totalSnapshotRegistered;
    uint256 public totalLegacyAllocated;
    bool public legacySnapshotSealed;
    bool public legacyImportClosed;

    struct LegacyAllocation {
        address beneficiary;
        uint256 amount;
        uint256 alreadyClaimed;
    }

    struct SnapshotAllocation {
        uint256 amount;
        uint256 alreadyClaimed;
    }

    mapping(address => SnapshotAllocation) public legacySnapshot;

    // Combined lifetime allocations and claims, including imported settlements.
    mapping(address => uint256) public allocations;
    mapping(address => uint256) public claimedAmounts;
    mapping(address => bool) public legacyImported;
    mapping(address => uint256) public legacyAllocations;
    mapping(address => uint256) public legacyClaimedAmounts;
    mapping(uint8 => uint256) public purchaseAllocationsByRound;
    uint256 public totalAllocated;
    uint256 public totalClaimed;

    event PresaleBound(address indexed presale);
    event PurchaseRegistered(address indexed beneficiary, uint8 indexed round, uint256 amount);
    event LegacyAllocationImported(address indexed beneficiary, uint256 amount, uint256 alreadyClaimed);
    event LegacyTokensMigrated(address indexed beneficiary, uint256 amount);
    event LegacySnapshotRegistered(address indexed beneficiary, uint256 amount, uint256 alreadyClaimed);
    event LegacySnapshotSealed(uint256 totalAllocated);
    event LegacyImportClosed(uint256 totalAllocated);
    event TokensClaimed(address indexed beneficiary, uint256 amount);

    constructor(address token, address admin, uint256 tge, uint256 cliffEnd, uint256 vestingEnd)
        Ownable(admin)
    {
        require(token.code.length > 0, "Invalid token");
        require(tge > 0 && tge < cliffEnd && cliffEnd < vestingEnd, "Invalid schedule");
        vestingToken = IERC20(token);
        tgeTimestamp = tge;
        cliffEndTimestamp = cliffEnd;
        vestingEndTimestamp = vestingEnd;
    }

    /// @dev One-time binding; no administrator can replace the presale afterwards.
    function setPresale(address presale_) external onlyOwner {
        require(presale == address(0), "Presale already bound");
        require(presale_.code.length > 0, "Invalid presale");
        IPresaleAllocationSource source = IPresaleAllocationSource(presale_);
        require(source.saleToken() == address(vestingToken), "Presale token mismatch");
        require(source.vesting() == address(this), "Presale escrow mismatch");
        previousPresale = source.previousPresale();
        legacySnapshotChainId = source.legacySnapshotChainId();
        legacySnapshotBlock = source.legacySnapshotBlock();
        legacyAllocationCap = source.legacyTokensSold();
        legacyImportClosed = legacyAllocationCap == 0;
        legacySnapshotSealed = legacyAllocationCap == 0;
        presale = presale_;
        emit PresaleBound(presale_);
    }

    /// @dev The presale transfers inventory here before adding an allocation.
    function registerPurchase(address beneficiary, uint8 round, uint256 amount) external {
        require(msg.sender == presale, "Only presale");
        require(block.timestamp < tgeTimestamp, "Allocations closed");
        require(round >= 1 && round <= 5, "Invalid round");
        require(round == 5, "Historical round");
        require(beneficiary != address(0) && amount > 0, "Invalid allocation");
        allocations[beneficiary] += amount;
        totalAllocated += amount;
        purchaseAllocationsByRound[round] += amount;
        require(purchaseAllocationsByRound[round] <= ROUND_FIVE_CAP, "Round cap exceeded");
        _requireFunded();
        emit PurchaseRegistered(beneficiary, round, amount);
    }

    /// @notice Register archival snapshot records once, before sealing the complete list.
    /// @dev Owner attests both fixed-block amounts and prior settlements; no live legacy calls.
    function registerLegacySnapshot(LegacyAllocation[] calldata entries) external onlyOwner {
        require(presale != address(0) && !legacySnapshotSealed, "Snapshot sealed");
        require(block.timestamp < tgeTimestamp, "Allocations closed");
        require(entries.length > 0, "Empty import");
        for (uint256 i = 0; i < entries.length; ++i) {
            LegacyAllocation calldata entry = entries[i];
            require(entry.beneficiary != address(0), "Invalid beneficiary");
            require(entry.amount > 0 && entry.alreadyClaimed <= entry.amount, "Invalid legacy allocation");
            require(legacySnapshot[entry.beneficiary].amount == 0, "Snapshot already registered");
            totalSnapshotRegistered += entry.amount;
            require(totalSnapshotRegistered <= legacyAllocationCap, "Legacy cap exceeded");
            legacySnapshot[entry.beneficiary] = SnapshotAllocation(entry.amount, entry.alreadyClaimed);
            emit LegacySnapshotRegistered(entry.beneficiary, entry.amount, entry.alreadyClaimed);
        }
    }

    function sealLegacySnapshot() external onlyOwner {
        require(presale != address(0) && !legacySnapshotSealed, "Snapshot sealed");
        require(block.timestamp < tgeTimestamp, "Allocations closed");
        require(totalSnapshotRegistered == legacyAllocationCap, "Snapshot incomplete");
        legacySnapshotSealed = true;
        emit LegacySnapshotSealed(totalSnapshotRegistered);
    }

    /// @notice Import funded obligations using only sealed records, without resubmitting amounts.
    function importLegacyAllocations(address[] calldata beneficiaries) external onlyOwner {
        _requireLegacyImportOpen();
        require(beneficiaries.length > 0, "Empty import");
        for (uint256 i = 0; i < beneficiaries.length; ++i) _recordLegacyAllocation(beneficiaries[i]);
        _requireFunded();
    }

    /// @notice A snapshot wallet can approve and escrow its remaining, unsettled entitlement.
    /// @dev Shares the import marker with administrative imports, so neither path can replay.
    function migrateLegacyTokens() external nonReentrant {
        _requireLegacyImportOpen();
        uint256 amount = _recordLegacyAllocation(msg.sender);
        uint256 balanceBefore = vestingToken.balanceOf(address(this));
        if (amount > 0) vestingToken.safeTransferFrom(msg.sender, address(this), amount);
        require(vestingToken.balanceOf(address(this)) - balanceBefore == amount, "Unsupported transfer fee");
        _requireFunded();
        emit LegacyTokensMigrated(msg.sender, amount);
    }

    /// @notice Permanently close imports after every legacy purchase has been accounted for.
    function closeLegacyImport() external onlyOwner {
        require(presale != address(0) && !legacyImportClosed, "Legacy import closed");
        require(totalLegacyAllocated == legacyAllocationCap, "Legacy import incomplete");
        legacyImportClosed = true;
        emit LegacyImportClosed(totalLegacyAllocated);
    }

    function _requireLegacyImportOpen() private view {
        require(presale != address(0) && !legacyImportClosed, "Legacy import closed");
        require(legacySnapshotSealed, "Seal snapshot first");
        require(block.timestamp < tgeTimestamp, "Allocations closed");
    }

    function _recordLegacyAllocation(address beneficiary) private returns (uint256 remaining) {
        require(beneficiary != address(0), "Invalid beneficiary");
        require(!legacyImported[beneficiary], "Legacy allocation already imported");
        SnapshotAllocation memory entry = legacySnapshot[beneficiary];
        uint256 amount = entry.amount;
        uint256 alreadyClaimed = entry.alreadyClaimed;
        require(amount > 0, "Not in snapshot");
        totalLegacyAllocated += amount;
        require(totalLegacyAllocated <= legacyAllocationCap, "Legacy cap exceeded");
        legacyImported[beneficiary] = true;
        legacyAllocations[beneficiary] = amount;
        legacyClaimedAmounts[beneficiary] = alreadyClaimed;
        allocations[beneficiary] += amount;
        claimedAmounts[beneficiary] += alreadyClaimed;
        totalAllocated += amount;
        totalClaimed += alreadyClaimed;
        emit LegacyAllocationImported(beneficiary, amount, alreadyClaimed);
        return amount - alreadyClaimed;
    }

    function outstandingObligation() public view returns (uint256) {
        return totalAllocated - totalClaimed;
    }

    function _requireFunded() private view {
        require(totalAllocated <= TOTAL_CAP, "Total allocation cap exceeded");
        require(vestingToken.balanceOf(address(this)) >= outstandingObligation(), "Allocation not funded");
    }

    function _vestedAmount(uint256 amount) private view returns (uint256) {
        if (block.timestamp <= cliffEndTimestamp) return 0;
        if (block.timestamp >= vestingEndTimestamp) return amount;
        return Math.mulDiv(
            amount, block.timestamp - cliffEndTimestamp, vestingEndTimestamp - cliffEndTimestamp
        );
    }

    function vestedAmount(address beneficiary) public view returns (uint256) {
        uint256 legacyAmount = legacyAllocations[beneficiary];
        // Past settlements can precede this schedule; they must not consume round 5's release.
        uint256 legacyVested = Math.max(_vestedAmount(legacyAmount), legacyClaimedAmounts[beneficiary]);
        return legacyVested + _vestedAmount(allocations[beneficiary] - legacyAmount);
    }

    function claimableAmount(address beneficiary) public view returns (uint256) {
        return vestedAmount(beneficiary) - claimedAmounts[beneficiary];
    }

    function claim() external nonReentrant returns (uint256 amount) {
        amount = claimableAmount(msg.sender);
        require(amount > 0, "Nothing to claim");
        uint256 legacyVested = _vestedAmount(legacyAllocations[msg.sender]);
        if (legacyVested > legacyClaimedAmounts[msg.sender]) {
            legacyClaimedAmounts[msg.sender] = legacyVested;
        }
        claimedAmounts[msg.sender] += amount;
        totalClaimed += amount;
        vestingToken.safeTransfer(msg.sender, amount);
        emit TokensClaimed(msg.sender, amount);
    }
}
