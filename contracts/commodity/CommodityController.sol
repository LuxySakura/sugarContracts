// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SugarGoodsToken} from "./SugarGoodsToken.sol";
import {CommoditySupplyPool} from "./CommoditySupplyPool.sol";

/// @notice One transferable series per immutable set of obligations. Prices can
/// change for new sales, but quantity, terms, place and deadlines cannot be reset.
abstract contract CommodityFulfillment is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant GRANT_ROLE = keccak256("GRANT_ROLE");
    bytes32 public constant OPERATIONS_ROLE = keccak256("OPERATIONS_ROLE");

    CommoditySupplyPool public immutable pool;
    SugarGoodsToken public immutable goods;
    IERC20 public immutable payment;
    address public immutable treasury;
    bytes32 public immutable terms; // Versioned terms, including issuer and delivery obligor.
    uint256 public immutable saleStep;
    uint64 public immutable reviewWindow;

    enum Status { None, Requested, Approved, Settled, Cancelled }
    enum Action { Delivery, Refund, Extension, Cancellation }

    struct Order {
        address buyer;
        Status status;
        uint64 appliedAt;
        uint64 reviewDue;
        uint64 originalDue;
        uint64 due;
        uint256 units;
        uint256 delivered;
        uint256 refunded;
        bytes32 application;
    }

    struct Proposal {
        uint256 nonce;
        address proposer;
        Action action;
        uint256 units;
        uint256 refund;
        uint64 newDue;
        bytes32 evidence;
    }

    uint256 public lastOrder;
    uint256 public lastProposal;
    mapping(uint256 => Order) private _orders;
    mapping(uint256 => Proposal) private _proposals;
    mapping(address => mapping(bytes32 => bool)) public usedApplication;

    event Granted(address indexed buyer, bytes32 indexed referenceId, uint256 supplyVersion, uint256 units);
    event PickupRequested(uint256 indexed id, address indexed buyer, bytes32 indexed application,
        uint256 units, uint64 reviewDue, uint64 due);
    event PickupApproved(uint256 indexed id, address indexed reviewer, bytes32 evidence);
    event Proposed(uint256 indexed id, uint256 indexed nonce, Proposal data);
    event ProposalVoided(uint256 indexed id, uint256 indexed nonce, address indexed actor);
    event Accepted(uint256 indexed id, uint256 indexed nonce, bytes32 indexed evidence, Action action, uint256 remaining);
    event PickupCancelled(uint256 indexed id, uint256 returnedUnits);
    event Disputed(uint256 indexed id, address indexed actor, bytes32 indexed evidence);

    constructor(address admin, CommoditySupplyPool pool_, SugarGoodsToken goods_, IERC20 payment_,
        address treasury_, bytes32 terms_, uint256 saleStep_, uint64 reviewWindow_) {
        require(admin != address(0) && treasury_ != address(0) && treasury_ != address(this)
            && address(payment_).code.length != 0 && address(payment_) != address(goods_)
            && address(goods_).code.length != 0 && address(pool_).code.length != 0, "Invalid parties");
        require(terms_ != 0 && saleStep_ > 0 && reviewWindow_ > 0
            && reviewWindow_ <= pool_.deliveryWindow(), "Invalid terms");
        pool = pool_;
        goods = goods_;
        payment = payment_;
        treasury = treasury_;
        terms = terms_;
        saleStep = saleStep_;
        reviewWindow = reviewWindow_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Remaining physical allowance in sale steps, independent of pricing.
    function capacityUnits() public view returns (uint256) {
        uint256 kg = pool.kilogramsPerUnit(address(this));
        if (kg == 0 || pool.suspended(address(this))) return 0;
        return pool.availableKg() / kg / saleStep * saleStep;
    }

    function grantGoods(address buyer, uint256 units, uint256 supplyVersion, bytes32 referenceId)
        external onlyRole(GRANT_ROLE) nonReentrant
    {
        require(buyer != address(this) && referenceId != 0, "Invalid grant");
        _reserve(units, supplyVersion, referenceId);
        goods.issue(buyer, units);
        emit Granted(buyer, referenceId, supplyVersion, units);
    }

    function _reserve(uint256 units, uint256 supplyVersion, bytes32 gift) internal {
        require(units > 0 && units % saleStep == 0, "Invalid step");
        pool.reserve(units, supplyVersion, gift);
    }

    function _pay(IERC20 asset, address from, address to, uint256 amount) internal {
        uint256 beforeSender = asset.balanceOf(from);
        uint256 beforeRecipient = asset.balanceOf(to);
        asset.safeTransferFrom(from, to, amount);
        require(asset.balanceOf(to) == beforeRecipient + amount
            && asset.balanceOf(from) + amount == beforeSender, "Inexact payment");
    }

    function order(uint256 id) external view returns (Order memory) { return _orders[id]; }
    function proposal(uint256 id) external view returns (Proposal memory) { return _proposals[id]; }

    function overdue(uint256 id) external view returns (bool) {
        Order storage o = _orders[id];
        return _open(o) && block.timestamp > o.due;
    }

    function requestPickup(uint256 units, bytes32 application) external nonReentrant returns (uint256 id) {
        require(units > 0 && application != 0 && !usedApplication[msg.sender][application], "Invalid application");
        usedApplication[msg.sender][application] = true;
        id = ++lastOrder;
        uint64 now_ = uint64(block.timestamp);
        uint64 due = now_ + pool.deliveryWindow();
        _orders[id] = Order(msg.sender, Status.Requested, now_, now_ + reviewWindow, due, due, units, 0, 0, application);
        IERC20(address(goods)).safeTransferFrom(msg.sender, address(this), units);
        emit PickupRequested(id, msg.sender, application, units, now_ + reviewWindow, due);
    }

    // Late review or delivery remains recordable. Neither operation restarts the clock.
    function approvePickup(uint256 id, bytes32 evidence) external onlyRole(OPERATIONS_ROLE) nonReentrant {
        Order storage o = _orders[id];
        require(o.status == Status.Requested && evidence != 0 && o.buyer != msg.sender, "Invalid review");
        o.status = Status.Approved;
        emit PickupApproved(id, msg.sender, evidence);
    }

    function proposeDelivery(uint256 id, uint256 units, bytes32 evidence) external onlyRole(OPERATIONS_ROLE) {
        require(_orders[id].status == Status.Approved, "Review required");
        _propose(id, Action.Delivery, units, 0, 0, evidence);
    }

    /// @dev Treasury authorizes the exact refund. Tokens are retired only after
    /// the buyer accepts that specific proposal and actually receives payment.
    function offerRefund(uint256 id, uint256 units, uint256 amount, bytes32 evidence) external {
        require(msg.sender == treasury && amount > 0, "Invalid refund");
        _propose(id, Action.Refund, units, amount, 0, evidence);
    }

    function proposeExtension(uint256 id, uint64 due, bytes32 evidence) external onlyRole(OPERATIONS_ROLE) {
        require(due > _orders[id].due && due > block.timestamp, "Invalid deadline");
        _propose(id, Action.Extension, 0, 0, due, evidence);
    }

    function proposeCancellation(uint256 id, bytes32 evidence) external onlyRole(OPERATIONS_ROLE) {
        _propose(id, Action.Cancellation, 0, 0, 0, evidence);
    }

    function _propose(uint256 id, Action action, uint256 units, uint256 refund, uint64 due, bytes32 evidence)
        private nonReentrant
    {
        Order storage o = _orders[id];
        require(_open(o) && msg.sender != o.buyer && evidence != 0, "Invalid proposal");
        require(_proposals[id].nonce == 0, "Proposal pending");
        if (action == Action.Delivery || action == Action.Refund) {
            require(units != 0 && units <= _remaining(o), "Invalid units");
            require(!pool.usedEvidence(evidence), "Duplicate evidence");
        }
        _proposals[id] = Proposal(++lastProposal, msg.sender, action, units, refund, due, evidence);
        emit Proposed(id, lastProposal, _proposals[id]);
    }

    /// @notice Dispute evidence is recorded without extinguishing any claim.
    function dispute(uint256 id, bytes32 evidence) external nonReentrant {
        Order storage o = _orders[id];
        require(_open(o) && evidence != 0 && o.buyer == msg.sender, "Invalid dispute");
        _void(id);
        emit Disputed(id, msg.sender, evidence);
    }

    function withdrawProposal(uint256 id, uint256 nonce) external nonReentrant {
        Proposal storage p = _proposals[id];
        require(p.nonce == nonce && p.proposer == msg.sender, "Invalid proposal");
        _void(id);
    }

    function _void(uint256 id) private {
        uint256 nonce = _proposals[id].nonce;
        if (nonce != 0) {
            delete _proposals[id];
            emit ProposalVoided(id, nonce, msg.sender);
        }
    }

    function acceptProposal(uint256 id, uint256 nonce) external nonReentrant {
        Order storage o = _orders[id];
        Proposal memory p = _proposals[id];
        require(o.buyer == msg.sender && _open(o) && nonce != 0 && nonce == p.nonce, "Invalid acceptance");
        if (p.action != Action.Refund) _checkRole(OPERATIONS_ROLE, p.proposer);
        delete _proposals[id];
        if (p.action == Action.Extension) {
            require(p.newDue > block.timestamp, "Expired extension");
            o.due = p.newDue;
        } else if (p.action == Action.Cancellation) {
            _cancel(id, o);
        } else {
            bool delivery = p.action == Action.Delivery;
            if (delivery) o.delivered += p.units;
            else o.refunded += p.units;
            if (_remaining(o) == 0) o.status = Status.Settled;
            if (!delivery) _pay(payment, treasury, o.buyer, p.refund);
            pool.settle(p.units, p.evidence, delivery);
            goods.retire(p.units);
        }
        emit Accepted(id, nonce, p.evidence, p.action, _remaining(o));
    }

    /// @notice After review the buyer and operator must agree to withdraw the request.
    /// Cancellation returns unfulfilled rights without releasing any capacity.
    function cancelPickup(uint256 id) external nonReentrant {
        Order storage o = _orders[id];
        require(o.status == Status.Requested && o.buyer == msg.sender, "Cannot cancel");
        _void(id);
        _cancel(id, o);
    }

    function _cancel(uint256 id, Order storage o) private {
        o.status = Status.Cancelled;
        uint256 units = _remaining(o);
        IERC20(address(goods)).safeTransfer(o.buyer, units);
        emit PickupCancelled(id, units);
    }

    function _open(Order storage o) private view returns (bool) {
        return o.status == Status.Requested || o.status == Status.Approved;
    }

    function _remaining(Order storage o) private view returns (uint256) {
        return o.units - o.delivered - o.refunded;
    }
}

/// @notice Original fixed-asset controller for the existing deployment and its tests.
contract CommodityController is CommodityFulfillment {
    bytes32 public constant PRICE_ROLE = keccak256("PRICE_ROLE");
    uint64 public constant QUOTE_DURATION = 90 days;

    struct Quote {
        uint256 version;
        uint64 publishedAt;
        uint64 expires;
        uint64 sourceTime;
        uint64 sourceExpiry;
        uint128 unitPrice;
        uint128 unitFees;
        bytes32 source; // Market/contract month, quality, FX and tax/freight calculation.
    }

    Quote public quote;

    event QuotePublished(uint256 indexed version, address indexed publisher, Quote data);
    event Purchased(address indexed buyer, uint256 indexed quoteVersion, uint256 indexed supplyVersion,
        uint256 units, uint256 paid, bytes32 terms);

    constructor(address admin, CommoditySupplyPool pool_, SugarGoodsToken goods_, IERC20 payment_,
        address treasury_, bytes32 terms_, uint256 saleStep_, uint64 reviewWindow_)
        CommodityFulfillment(admin, pool_, goods_, payment_, treasury_, terms_, saleStep_, reviewWindow_) {}

    function publishQuote(uint64 sourceTime, uint64 sourceExpiry, uint128 price, uint128 fees, bytes32 source)
        external onlyRole(PRICE_ROLE) nonReentrant
    {
        require(price > 0 && source != 0 && sourceTime > 0 && sourceTime <= block.timestamp
            && sourceTime >= quote.sourceTime && sourceExpiry > block.timestamp
            && sourceExpiry <= sourceTime + QUOTE_DURATION, "Invalid quote");
        // Corrections may shorten the validity of a reading but cannot refresh it.
        require(sourceTime != quote.sourceTime || sourceExpiry <= quote.sourceExpiry, "Source expiry extended");
        uint64 now_ = uint64(block.timestamp);
        quote = Quote(quote.version + 1, now_, now_ + QUOTE_DURATION, sourceTime, sourceExpiry, price, fees, source);
        emit QuotePublished(quote.version, msg.sender, quote);
    }

    function availableUnits() external view returns (uint256) {
        return _quoteActive() ? capacityUnits() : 0;
    }

    function _quoteActive() private view returns (bool) {
        return quote.version != 0 && block.timestamp < quote.expires && block.timestamp < quote.sourceExpiry;
    }

    function buy(uint256 units, uint256 quoteVersion, uint256 supplyVersion, uint256 maxCost) external nonReentrant {
        require(quote.version == quoteVersion && _quoteActive(), "Stale quote");
        uint256 cost = units * (uint256(quote.unitPrice) + quote.unitFees);
        require(cost <= maxCost, "Cost exceeds limit");
        _reserve(units, supplyVersion, 0);
        _pay(payment, msg.sender, treasury, cost);
        goods.issue(msg.sender, units);
        emit Purchased(msg.sender, quoteVersion, supplyVersion, units, cost, terms);
    }
}
