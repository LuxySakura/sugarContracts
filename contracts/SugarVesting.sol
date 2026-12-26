// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract SugarVesting is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    error ZeroAddress();
    error InvalidSchedule();
    error InvalidMerkleRoot();
    error InvalidProof();
    error NothingToClaim();
    error InsufficientExcess();
    error AllocationBelowClaimed();

    bytes32 public constant ROOT_MANAGER_ROLE = keccak256("ROOT_MANAGER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    uint256 public constant BPS_DENOMINATOR = 10_000;

    IERC20 public immutable vestingToken;
    uint64 public immutable tgeTimestamp;
    uint64 public immutable cliffDuration;
    uint64 public immutable vestingDuration;
    uint64 public immutable cliffEndTimestamp;
    uint64 public immutable vestingEndTimestamp;
    uint256 public immutable tgeUnlockBps;

    bytes32 public merkleRoot;
    uint256 public totalVestingAllocation;
    uint256 public totalClaimed;

    mapping(address => uint256) public claimedAmounts;

    event MerkleRootUpdated(bytes32 indexed previousRoot, bytes32 indexed newRoot);
    event TotalVestingAllocationUpdated(uint256 previousAmount, uint256 newAmount);
    event TokensClaimed(address indexed beneficiary, uint256 amount);
    event ExcessWithdrawn(address indexed to, uint256 amount);

    constructor(
        address token,
        address admin,
        bytes32 merkleRoot_,
        uint256 totalVestingAllocation_,
        uint64 tgeTimestamp_,
        uint64 cliffDuration_,
        uint64 vestingDuration_,
        uint256 tgeUnlockBps_
    ) {
        if (token == address(0) || admin == address(0)) revert ZeroAddress();
        if (merkleRoot_ == bytes32(0)) revert InvalidMerkleRoot();
        if (vestingDuration_ == 0 || tgeUnlockBps_ > BPS_DENOMINATOR) revert InvalidSchedule();

        vestingToken = IERC20(token);
        merkleRoot = merkleRoot_;
        totalVestingAllocation = totalVestingAllocation_;
        tgeTimestamp = tgeTimestamp_;
        cliffDuration = cliffDuration_;
        vestingDuration = vestingDuration_;
        cliffEndTimestamp = tgeTimestamp_ + cliffDuration_;
        vestingEndTimestamp = tgeTimestamp_ + cliffDuration_ + vestingDuration_;
        tgeUnlockBps = tgeUnlockBps_;

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ROOT_MANAGER_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    function claim(
        uint256 totalAllocated,
        bytes32[] calldata proof
    ) external whenNotPaused nonReentrant returns (uint256 claimedAmount) {
        if (!verifyProof(msg.sender, totalAllocated, proof)) revert InvalidProof();

        uint256 vested = vestedAmountAt(totalAllocated, uint64(block.timestamp));
        uint256 alreadyClaimed = claimedAmounts[msg.sender];
        if (vested < alreadyClaimed) revert AllocationBelowClaimed();

        claimedAmount = vested - alreadyClaimed;
        if (claimedAmount == 0) revert NothingToClaim();

        claimedAmounts[msg.sender] = alreadyClaimed + claimedAmount;
        totalClaimed += claimedAmount;

        vestingToken.safeTransfer(msg.sender, claimedAmount);
        emit TokensClaimed(msg.sender, claimedAmount);
    }

    function setMerkleRoot(bytes32 newRoot) external onlyRole(ROOT_MANAGER_ROLE) {
        if (newRoot == bytes32(0)) revert InvalidMerkleRoot();

        bytes32 previousRoot = merkleRoot;
        merkleRoot = newRoot;

        emit MerkleRootUpdated(previousRoot, newRoot);
    }

    function setTotalVestingAllocation(uint256 newTotalVestingAllocation) external onlyRole(ROOT_MANAGER_ROLE) {
        if (newTotalVestingAllocation < totalClaimed) revert AllocationBelowClaimed();

        uint256 previousAmount = totalVestingAllocation;
        totalVestingAllocation = newTotalVestingAllocation;

        emit TotalVestingAllocationUpdated(previousAmount, newTotalVestingAllocation);
    }

    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    function vestedAmount(uint256 totalAllocated) external view returns (uint256) {
        return vestedAmountAt(totalAllocated, uint64(block.timestamp));
    }

    function vestedAmountAt(uint256 totalAllocated, uint64 timestamp) public view returns (uint256) {
        if (timestamp < tgeTimestamp) {
            return 0;
        }

        uint256 tgeAmount = (totalAllocated * tgeUnlockBps) / BPS_DENOMINATOR;
        if (timestamp < cliffEndTimestamp) {
            return tgeAmount;
        }

        if (timestamp >= vestingEndTimestamp) {
            return totalAllocated;
        }

        uint256 remainingAmount = totalAllocated - tgeAmount;
        uint256 elapsed = timestamp - cliffEndTimestamp;
        return tgeAmount + ((remainingAmount * elapsed) / vestingDuration);
    }

    function releasableAmount(
        address beneficiary,
        uint256 totalAllocated,
        bytes32[] calldata proof
    ) external view returns (uint256) {
        if (!verifyProof(beneficiary, totalAllocated, proof)) revert InvalidProof();

        uint256 vested = vestedAmountAt(totalAllocated, uint64(block.timestamp));
        uint256 alreadyClaimed = claimedAmounts[beneficiary];
        if (vested < alreadyClaimed) revert AllocationBelowClaimed();

        return vested - alreadyClaimed;
    }

    function verifyProof(
        address beneficiary,
        uint256 totalAllocated,
        bytes32[] calldata proof
    ) public view returns (bool) {
        return MerkleProof.verifyCalldata(proof, merkleRoot, leafHash(beneficiary, totalAllocated));
    }

    function leafHash(address beneficiary, uint256 totalAllocated) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(beneficiary, totalAllocated))));
    }

    function outstandingObligation() public view returns (uint256) {
        return totalVestingAllocation - totalClaimed;
    }

    function excessBalance() public view returns (uint256) {
        uint256 balance = vestingToken.balanceOf(address(this));
        uint256 obligation = outstandingObligation();
        if (balance <= obligation) {
            return 0;
        }

        return balance - obligation;
    }

    function withdrawExcess(address to, uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (to == address(0)) revert ZeroAddress();
        if (amount > excessBalance()) revert InsufficientExcess();

        vestingToken.safeTransfer(to, amount);
        emit ExcessWithdrawn(to, amount);
    }

    function supportsInterface(bytes4 interfaceId) public view override(AccessControl) returns (bool) {
        return super.supportsInterface(interfaceId);
    }
}
