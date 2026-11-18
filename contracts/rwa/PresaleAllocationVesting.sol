// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract PresaleAllocationVesting is AccessControl {
    using SafeERC20 for IERC20;

    bytes32 public constant LEDGER_ROLE = keccak256("LEDGER_ROLE");
    IERC20 public immutable asset;
    uint256 public outstanding;

    struct Batch {
        uint256 total;
        uint64 starts;
        uint64 cliff;
        uint64 end;
    }

    struct Allocation {
        bytes32 batch;
        address beneficiary;
        uint256 amount;
        uint256 claimed;
    }

    mapping(bytes32 => Batch) public batches;
    mapping(bytes32 => Allocation) public allocations;

    event AllocationImported(bytes32 indexed batch, bytes32 indexed id, address indexed beneficiary, uint256 amount);
    event BatchActivated(bytes32 indexed batch, uint256 total, uint64 starts, uint64 cliff, uint64 end);
    event Claimed(bytes32 indexed id, address indexed beneficiary, uint256 amount, uint256 cumulative);

    constructor(IERC20 asset_, address admin, address ledger) {
        asset = asset_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(LEDGER_ROLE, ledger);
    }

    function importAllocations(bytes32 batch, bytes32[] calldata ids, address[] calldata accounts, uint256[] calldata amounts)
        external onlyRole(LEDGER_ROLE)
    {
        Batch storage record = batches[batch];
        require(batch != 0 && ids.length != 0 && ids.length == accounts.length && ids.length == amounts.length, "Invalid rows");
        for (uint256 i; i < ids.length; ++i) {
            Allocation storage row = allocations[ids[i]];
            if (row.beneficiary != address(0)) {
                require(row.batch == batch && row.beneficiary == accounts[i] && row.amount == amounts[i], "Allocation conflict");
                continue;
            }
            require(record.end == 0 && ids[i] != 0 && accounts[i] != address(0) && amounts[i] != 0, "Invalid or frozen allocation");
            allocations[ids[i]] = Allocation(batch, accounts[i], amounts[i], 0);
            record.total += amounts[i];
            emit AllocationImported(batch, ids[i], accounts[i], amounts[i]);
        }
    }

    function activate(bytes32 batch, uint256 confirmedTotal, uint64 starts, uint64 cliff, uint64 end)
        external onlyRole(LEDGER_ROLE)
    {
        Batch storage record = batches[batch];
        require(record.end == 0 && record.total != 0 && record.total == confirmedTotal, "Invalid batch total or frozen");
        require(starts >= block.timestamp && starts < cliff && cliff < end, "Invalid schedule");
        outstanding += record.total;
        require(asset.balanceOf(address(this)) >= outstanding, "Insufficient reserve");
        record.starts = starts;
        record.cliff = cliff;
        record.end = end;
        emit BatchActivated(batch, confirmedTotal, starts, cliff, end);
    }

    function vested(bytes32 id, uint256 timestamp) public view returns (uint256) {
        Allocation storage row = allocations[id];
        Batch storage batch = batches[row.batch];
        if (batch.end == 0 || timestamp <= batch.cliff) return 0;
        if (timestamp >= batch.end) return row.amount;
        return Math.mulDiv(row.amount, timestamp - batch.cliff, batch.end - batch.cliff);
    }

    function claimable(bytes32 id) public view returns (uint256) {
        return vested(id, block.timestamp) - allocations[id].claimed;
    }

    function claim(bytes32 id) external {
        Allocation storage row = allocations[id];
        require(row.beneficiary == msg.sender, "Wrong beneficiary");
        uint256 amount = claimable(id);
        require(amount != 0, "Nothing to claim");
        row.claimed += amount;
        outstanding -= amount;
        asset.safeTransfer(msg.sender, amount);
        emit Claimed(id, msg.sender, amount, row.claimed);
    }
}
