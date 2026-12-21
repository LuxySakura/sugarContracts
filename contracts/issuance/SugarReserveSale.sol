// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SugarFixedSupply} from "./SugarFixedSupply.sol";

/// @notice Spot sales from one separately approved, unencumbered SUGAR account.
/// Governance verifies the source of funds and off-chain obligations beforehand.
contract SugarReserveSale is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Terms {
        bytes32 terms;
        bytes32 purpose;
        address recipient;
        uint64 opens;
        uint64 ends;
        uint256 quantity;
        uint256 unitPrice; // payment token's smallest units per whole SUGAR
    }

    SugarFixedSupply public immutable equity;
    IERC20 public immutable payment;
    address public immutable governance;
    address public immutable reserve;
    bool public paused;
    uint256 public escrowed;
    mapping(bytes32 => Terms) public batches;
    mapping(bytes32 => bool) public funded;
    mapping(bytes32 => uint256) public remaining;
    mapping(address => mapping(bytes32 => bool)) public purchased;

    event Approved(bytes32 indexed id, Terms data);
    event Funded(bytes32 indexed id, uint256 quantity);
    event Purchased(bytes32 indexed id, address indexed buyer, bytes32 indexed orderId, uint256 quantity, uint256 paid);
    event Returned(bytes32 indexed id, uint256 quantity);
    event PauseChanged(bool paused);

    constructor(SugarFixedSupply equity_, IERC20 payment_, address governance_, address reserve_) {
        require(address(payment_).code.length != 0 && address(payment_) != address(equity_), "Invalid payment asset");
        for (uint256 i; i < 6; ++i) require(reserve_ != equity_.allocationWallets(i), "Separate reserve required");
        require(reserve_ != address(0) && reserve_ != address(this) && reserve_ != address(equity_)
            && reserve_ != address(payment_) && governance_ != address(0) && governance_ != reserve_, "Separate reserve required");
        equity = equity_;
        payment = payment_;
        governance = governance_;
        reserve = reserve_;
    }

    function setPaused(bool value) external {
        require(msg.sender == governance, "Governance required");
        paused = value;
        emit PauseChanged(value);
    }

    function approveBatch(bytes32 id, Terms calldata t) external {
        require(msg.sender == governance && !paused && equity.tgeTimestamp() != 0
            && block.timestamp >= equity.tgeTimestamp(), "Approval unavailable");
        require(reserve != equity.presaleVault(), "Separate reserve required");
        require(id != 0 && batches[id].quantity == 0 && t.terms != 0 && t.purpose != 0, "Invalid reference");
        require(t.recipient != address(0) && t.recipient != address(this) && t.quantity > 0 && t.unitPrice > 0
            && t.opens >= block.timestamp && t.ends > t.opens, "Invalid terms");
        batches[id] = t;
        emit Approved(id, t);
    }

    function fund(bytes32 id) external nonReentrant {
        Terms storage t = batches[id];
        require(msg.sender == reserve && !paused && !funded[id] && block.timestamp < t.ends, "Funding unavailable");
        uint256 beforeBalance = equity.balanceOf(address(this));
        funded[id] = true;
        remaining[id] = t.quantity;
        escrowed += t.quantity;
        IERC20(address(equity)).safeTransferFrom(msg.sender, address(this), t.quantity);
        require(equity.balanceOf(address(this)) == beforeBalance + t.quantity, "Incomplete reserve");
        emit Funded(id, t.quantity);
    }

    function buy(bytes32 id, bytes32 orderId, bytes32 acceptedTerms, uint256 quantity, uint256 maxCost)
        external nonReentrant
    {
        Terms storage t = batches[id];
        require(!paused && t.terms == acceptedTerms && block.timestamp >= t.opens && block.timestamp < t.ends,
            "Sale unavailable");
        require(orderId != 0 && !purchased[msg.sender][orderId], "Duplicate order");
        require(quantity > 0 && quantity <= remaining[id], "Insufficient inventory");
        uint256 cost = Math.mulDiv(quantity, t.unitPrice, 1 ether, Math.Rounding.Ceil);
        require(cost <= maxCost, "Price limit");
        purchased[msg.sender][orderId] = true;
        remaining[id] -= quantity;
        escrowed -= quantity;
        uint256 buyerCash = payment.balanceOf(msg.sender);
        uint256 proceeds = payment.balanceOf(t.recipient);
        payment.safeTransferFrom(msg.sender, t.recipient, cost);
        require(payment.balanceOf(msg.sender) + cost == buyerCash && payment.balanceOf(t.recipient) == proceeds + cost,
            "Inexact payment");
        IERC20(address(equity)).safeTransfer(msg.sender, quantity);
        emit Purchased(id, msg.sender, orderId, quantity, cost);
    }

    /// @notice Closing is final. Even on emergency pause no one can redirect the unsold balance.
    function close(bytes32 id) external nonReentrant {
        uint256 amount = remaining[id];
        require(amount != 0 && (block.timestamp >= batches[id].ends ||
            (paused && (msg.sender == governance || msg.sender == reserve))), "Cannot close");
        remaining[id] = 0;
        escrowed -= amount;
        IERC20(address(equity)).safeTransfer(reserve, amount);
        emit Returned(id, amount);
    }
}
