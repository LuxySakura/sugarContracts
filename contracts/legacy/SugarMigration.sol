// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IMigrationVesting} from "../interfaces/IPresaleVesting.sol";
import {IPresaleAllocationSource} from "../interfaces/IPresaleAllocationSource.sol";

interface IBurnableSugar is IERC20Metadata {
    function burnFrom(address account, uint256 value) external;
}

/// @notice Burns the caller's actual old SUGAR before releasing an equal reserve amount.
contract SugarMigration is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MIGRATION_CAP = 200_000_000 ether;
    IBurnableSugar public immutable oldToken;
    IERC20 public immutable newToken;
    IMigrationVesting public immutable vesting;
    uint256 public immutable legacySupplyAtSnapshot;
    address public presale;
    address public previousPresale;
    uint256 public legacySnapshotChainId;
    uint256 public legacySnapshotBlock;
    uint256 public historicalCap;
    uint256 public onchainHistoricalTotal;
    uint256 public totalHistoricalRegistered;
    uint256 public totalSnapshotRegistered;
    bool public snapshotSealed;
    uint256 public totalMigrated;
    uint256 public totalMigratedToVesting;
    mapping(address => uint256) public historicalEntitlement;
    mapping(address => uint256) public entitlement;
    mapping(address => uint256) public historicalMigrated;
    mapping(address => uint256) public migrated;

    struct Holder { address beneficiary; uint256 amount; uint256 presaleAmount; }
    event PresaleBound(address indexed presale, uint256 historicalCap);
    event HolderRegistered(address indexed beneficiary, uint256 amount, uint256 presaleAmount);
    event SnapshotSealed(uint256 supply, uint256 historicalAmount);
    event Migrated(address indexed account, uint256 amount, uint256 vested, uint256 liquid);

    constructor(address oldToken_, address newToken_, address vesting_, address admin, uint256 snapshotSupply) Ownable(admin) {
        require(oldToken_ != newToken_, "Tokens must differ");
        require(IERC20Metadata(oldToken_).decimals() == 18 && IERC20Metadata(newToken_).decimals() == 18,
            "Tokens must use 18 decimals");
        require(IERC20(oldToken_).totalSupply() <= MIGRATION_CAP, "Legacy supply exceeds reserve");
        require(snapshotSupply <= MIGRATION_CAP, "Snapshot supply exceeds reserve");
        require(IMigrationVesting(vesting_).vestingToken() == newToken_, "Vesting token mismatch");
        oldToken = IBurnableSugar(oldToken_);
        newToken = IERC20(newToken_);
        vesting = IMigrationVesting(vesting_);
        legacySupplyAtSnapshot = snapshotSupply;
    }

    function bindPresale(address presale_) external onlyOwner {
        require(presale == address(0), "Presale already bound");
        IPresaleAllocationSource source = IPresaleAllocationSource(presale_);
        require(source.saleToken() == address(newToken), "Presale token mismatch");
        require(source.vesting() == address(vesting), "Presale escrow mismatch");
        previousPresale = source.previousPresale();
        legacySnapshotChainId = source.legacySnapshotChainId();
        legacySnapshotBlock = source.legacySnapshotBlock();
        onchainHistoricalTotal = source.legacyTokensSold();
        historicalCap = onchainHistoricalTotal;
        require(historicalCap <= legacySupplyAtSnapshot, "Historical cap exceeded");
        require(legacySupplyAtSnapshot == 0 || (previousPresale != address(0)
            && legacySnapshotChainId == block.chainid && legacySnapshotBlock > 0), "Invalid snapshot provenance");
        snapshotSealed = legacySupplyAtSnapshot == 0;
        presale = presale_;
        emit PresaleBound(presale_, historicalCap);
    }

    /// @dev Fixed-block holder quotas distinguish presale rights from ordinary reserves.
    function registerSnapshot(Holder[] calldata entries) external onlyOwner {
        require(presale != address(0) && !snapshotSealed, "Snapshot sealed");
        require(entries.length > 0, "Empty snapshot");
        for (uint256 i = 0; i < entries.length; ++i) {
            Holder calldata entry = entries[i];
            require(entry.beneficiary != address(0) && entry.amount > 0, "Invalid allocation");
            require(entry.presaleAmount <= entry.amount, "Invalid presale amount");
            require(entitlement[entry.beneficiary] == 0, "Holder already registered");
            totalSnapshotRegistered += entry.amount;
            require(totalSnapshotRegistered <= legacySupplyAtSnapshot, "Snapshot supply exceeded");
            totalHistoricalRegistered += entry.presaleAmount;
            require(totalHistoricalRegistered <= legacySupplyAtSnapshot, "Historical cap exceeded");
            entitlement[entry.beneficiary] = entry.amount;
            historicalEntitlement[entry.beneficiary] = entry.presaleAmount;
            emit HolderRegistered(entry.beneficiary, entry.amount, entry.presaleAmount);
        }
    }

    function sealSnapshot() external onlyOwner {
        require(presale != address(0) && !snapshotSealed, "Snapshot sealed");
        require(totalSnapshotRegistered == legacySupplyAtSnapshot && totalHistoricalRegistered >= onchainHistoricalTotal,
            "Snapshot incomplete");
        // Manual presales are reconciled before sealing, independently of round-five activation.
        historicalCap = totalHistoricalRegistered;
        snapshotSealed = true;
        emit SnapshotSealed(legacySupplyAtSnapshot, historicalCap);
    }

    /// @notice Partial conversions are allowed; historical presale entitlement is always vested first.
    /// @dev No administrator withdrawal, recipient override, or expiry of ordinary migration rights.
    function migrate(uint256 amount) external nonReentrant {
        require(presale != address(0) && snapshotSealed, "Seal snapshot first");
        require(vesting.migration() == address(this) && vesting.presale() == presale, "Bind vesting first");
        require(amount > 0, "Amount must be positive");
        require(migrated[msg.sender] + amount <= entitlement[msg.sender], "Snapshot quota exceeded");
        require(totalMigrated + amount <= MIGRATION_CAP, "Migration cap exceeded");
        require(newToken.balanceOf(address(this)) >= amount, "Reserve not funded");

        uint256 balanceBefore = oldToken.balanceOf(msg.sender);
        uint256 supplyBefore = oldToken.totalSupply();
        oldToken.burnFrom(msg.sender, amount);
        require(balanceBefore >= amount && supplyBefore >= amount
            && oldToken.balanceOf(msg.sender) == balanceBefore - amount
            && oldToken.totalSupply() == supplyBefore - amount, "Unsupported legacy burn");

        uint256 remainingHistory = historicalEntitlement[msg.sender] - historicalMigrated[msg.sender];
        uint256 locked = amount < remainingHistory ? amount : remainingHistory;
        totalMigrated += amount;
        migrated[msg.sender] += amount;
        if (locked > 0) {
            historicalMigrated[msg.sender] += locked;
            totalMigratedToVesting += locked;
            newToken.safeTransfer(address(vesting), locked);
            vesting.registerMigration(msg.sender, locked);
        }
        uint256 liquid = amount - locked;
        if (liquid > 0) newToken.safeTransfer(msg.sender, liquid);
        emit Migrated(msg.sender, amount, locked, liquid);
    }
}
