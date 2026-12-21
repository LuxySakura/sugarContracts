// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {SugarPresaleVestingUpgradeable} from "../SugarPresaleVestingUpgradeable.sol";

/// @notice Import actual purchases, not old token balances, grants or receipt
/// transfers. All versions and verified cash rows represent the same pSUGAR
/// entitlement. No buyer approval, surrender or second claim is needed.
contract HistoricalPresaleAdapter {
    struct Row {
        bytes32 businessId;
        bytes32 paymentRef;
        address beneficiary;
        uint8 round;
        uint256 amount;
        bool offline;
    }
    struct Key { address beneficiary; uint8 round; }
    struct Credit { uint256 amount; bool loaded; }

    address public immutable registrar;
    address public immutable approver;
    SugarPresaleVestingUpgradeable public immutable vesting;
    address public immutable newToken;
    uint256 public immutable snapshotBlock;
    uint256[5] public approvedTotals;
    uint256[5] public registeredTotals;
    uint256[5] public onlineTotals;
    uint256 public outstanding;
    bool public snapshotSealed;
    mapping(bytes32 => bool) public businessRecorded;
    mapping(bytes32 => bool) public paymentRecorded;
    mapping(uint8 => mapping(address => Credit)) public entitlements;

    event RowRegistered(bytes32 indexed businessId, bytes32 indexed paymentRef, address indexed beneficiary,
        uint8 round, uint256 amount, bool offline);
    event SnapshotSealed(uint256 indexed snapshotBlock, uint256 total);
    event Loaded(address indexed beneficiary, uint8 indexed round, uint256 amount);

    constructor(address registrar_, address approver_, SugarPresaleVestingUpgradeable vault,
        uint256 height, uint256[5] memory totals)
    {
        require(registrar_ != address(0) && approver_ != address(0) && registrar_ != approver_, "Separate reviewers");
        require(height != 0 && height < block.number, "Invalid snapshot block");
        require(vault.historicalSource() == address(0) && vault.tgeTimestamp() == 0, "Vault unavailable");
        for (uint8 i; i < 5; ++i) {
            require(totals[i] <= vault.roundCap(i + 1), "Round cap exceeded");
            outstanding += totals[i];
        }
        require(outstanding != 0, "Empty snapshot");
        registrar = registrar_;
        approver = approver_;
        vesting = vault;
        newToken = address(vault.vestingToken());
        snapshotBlock = height;
        approvedTotals = totals;
    }

    /// @dev Each paymentRef is a canonical event ID or an opaque bank record ID.
    /// Multiple purchases by the same beneficiary in one round are combined.
    function registerRows(Row[] calldata rows) external {
        require(msg.sender == registrar && !snapshotSealed, "Registration unavailable");
        require(rows.length != 0, "Empty batch");
        for (uint256 i; i < rows.length; ++i) {
            Row calldata row = rows[i];
            require(row.round >= 1 && row.round <= 5 && row.amount > 0 && row.beneficiary != address(0)
                && row.beneficiary != address(this) && row.beneficiary != address(vesting)
                && row.beneficiary != newToken && row.beneficiary != address(vesting.receiptToken())
                && row.beneficiary != vesting.presale(), "Invalid entitlement");
            require(row.businessId != 0 && row.paymentRef != 0, "Missing payment evidence");
            require(!businessRecorded[row.businessId] && !paymentRecorded[row.paymentRef], "Duplicate evidence");
            businessRecorded[row.businessId] = true;
            paymentRecorded[row.paymentRef] = true;
            uint8 idx = row.round - 1;
            registeredTotals[idx] += row.amount;
            require(registeredTotals[idx] <= approvedTotals[idx], "Snapshot quota exceeded");
            if (!row.offline) onlineTotals[idx] += row.amount;
            entitlements[row.round][row.beneficiary].amount += row.amount;
            emit RowRegistered(row.businessId, row.paymentRef, row.beneficiary, row.round, row.amount, row.offline);
        }
    }

    function sealSnapshot() external {
        require(msg.sender == approver && !snapshotSealed, "Approval unavailable");
        for (uint8 i; i < 5; ++i) require(registeredTotals[i] == approvedTotals[i], "Incomplete round");
        snapshotSealed = true;
        emit SnapshotSealed(snapshotBlock, outstanding);
    }

    /// @notice Anyone can relay approved rows in bounded batches. The only
    /// recipient is the approved wallet. Retries never mint another receipt.
    function loadBatch(Key[] calldata keys) external {
        require(snapshotSealed && vesting.historicalSource() == address(this), "Inactive snapshot");
        require(keys.length > 0, "Empty batch");
        for (uint256 i; i < keys.length; ++i) {
            Key calldata key = keys[i];
            Credit storage credit = entitlements[key.round][key.beneficiary];
            require(credit.amount > 0, "Unknown credit");
            if (credit.loaded) continue;
            credit.loaded = true;
            outstanding -= credit.amount;
            vesting.registerHistorical(key.beneficiary, key.round, credit.amount);
            emit Loaded(key.beneficiary, key.round, credit.amount);
        }
    }
}
