// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract SugarLockPool is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable asset;
    uint64 public immutable duration;
    uint256 public nextId = 1;

    struct Position {
        address beneficiary;
        uint256 amount;
        uint64 starts;
        uint64 ends;
        bool withdrawn;
    }

    mapping(uint256 => Position) public positions;
    event Locked(uint256 indexed id, address indexed beneficiary, uint256 amount, uint64 starts, uint64 ends);
    event Withdrawn(uint256 indexed id, address indexed beneficiary, uint256 amount);

    constructor(IERC20 asset_, uint64 duration_) {
        require(duration_ != 0, "Invalid duration");
        asset = asset_;
        duration = duration_;
    }

    function lock(uint256 amount) external nonReentrant returns (uint256 id) {
        require(amount != 0, "Zero amount");
        id = nextId++;
        uint64 starts = uint64(block.timestamp);
        uint64 ends = starts + duration;
        positions[id] = Position(msg.sender, amount, starts, ends, false);
        asset.safeTransferFrom(msg.sender, address(this), amount);
        emit Locked(id, msg.sender, amount, starts, ends);
    }

    function withdraw(uint256 id) external nonReentrant {
        Position storage position = positions[id];
        require(position.beneficiary == msg.sender && !position.withdrawn, "Unavailable position");
        require(block.timestamp >= position.ends, "Lock has not expired");
        position.withdrawn = true;
        asset.safeTransfer(msg.sender, position.amount);
        emit Withdrawn(id, msg.sender, position.amount);
    }
}
