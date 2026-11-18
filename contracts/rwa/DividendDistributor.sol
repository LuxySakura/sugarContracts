// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract DividendDistributor is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant FINANCE_ROLE = keccak256("FINANCE_ROLE");
    IERC20 public immutable asset;
    uint256 public outstanding;

    struct Period {
        bytes32 root;
        uint64 starts;
        uint64 ends;
        uint16 baseBps;
        uint256 declaredCash;
        uint256 baseRemaining;
        uint256 rewardRemaining;
    }

    mapping(bytes32 => Period) public periods;
    mapping(bytes32 => mapping(address => bool)) public claimed;
    event PeriodPublished(bytes32 indexed id, bytes32 root, uint64 starts, uint64 ends, uint16 baseBps,
        uint256 declaredCash, uint256 baseFunded, uint256 rewardFunded);
    event DividendClaimed(bytes32 indexed id, address indexed beneficiary, uint256 base, uint256 reward);

    constructor(IERC20 asset_, address admin, address finance) {
        asset = asset_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(FINANCE_ROLE, finance);
    }

    function publish(bytes32 id, Period calldata period) external onlyRole(FINANCE_ROLE) nonReentrant {
        require(id != 0 && periods[id].root == 0 && period.root != 0, "Invalid or published period");
        require(period.starts < period.ends && period.ends <= block.timestamp && period.baseBps <= 10_000, "Invalid period");
        uint256 baseBudget = Math.mulDiv(period.declaredCash, period.baseBps, 10_000);
        require(period.baseRemaining <= baseBudget && period.rewardRemaining <= period.declaredCash - baseBudget, "Exceeds period budget");
        uint256 funded = period.baseRemaining + period.rewardRemaining;
        require(funded != 0, "Zero funding");
        uint256 beforeFunding = asset.balanceOf(address(this));
        asset.safeTransferFrom(msg.sender, address(this), funded);
        require(asset.balanceOf(address(this)) == beforeFunding + funded, "Incomplete funding");
        outstanding += funded;
        periods[id] = period;
        emit PeriodPublished(id, period.root, period.starts, period.ends, period.baseBps, period.declaredCash,
            period.baseRemaining, period.rewardRemaining);
    }

    function leaf(bytes32 id, address beneficiary, uint256 base, uint256 reward) public view returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(block.chainid, address(this), id, beneficiary, base, reward))));
    }

    function claim(bytes32 id, uint256 base, uint256 reward, bytes32[] calldata proof) external nonReentrant {
        Period storage period = periods[id];
        require(period.root != 0 && !claimed[id][msg.sender] && base + reward != 0, "Unavailable claim");
        require(MerkleProof.verifyCalldata(proof, period.root, leaf(id, msg.sender, base, reward)), "Invalid proof");
        require(base <= period.baseRemaining && reward <= period.rewardRemaining, "Exceeds funded amount");
        claimed[id][msg.sender] = true;
        period.baseRemaining -= base;
        period.rewardRemaining -= reward;
        outstanding -= base + reward;
        asset.safeTransfer(msg.sender, base + reward);
        emit DividendClaimed(id, msg.sender, base, reward);
    }
}
