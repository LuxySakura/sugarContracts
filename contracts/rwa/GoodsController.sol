// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SugarGoodsToken} from "./SugarGoodsToken.sol";

interface IGoodsPriceSource {
    function quote() external view returns (uint64 version, uint64 publishedAt, uint64 expires,
        uint256 pricePerUnit, uint256 feePerUnit);
}

contract GoodsController is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant OPERATIONS_ROLE = keccak256("OPERATIONS_ROLE");
    SugarGoodsToken public immutable goods;
    IERC20 public immutable payment;
    IGoodsPriceSource public immutable priceSource;
    address public immutable treasury;
    uint64 public immutable pickupDuration;
    uint256 public nextOrder = 1;
    uint256 public fulfilled;
    uint256 public outstanding;

    struct Resources {
        uint64 version;
        uint64 publishedAt;
        uint64 expires;
        uint64 supplyThrough;
        uint256 warehouseUnits;
        uint16 warehouseLimitBps;
        uint256 supplyUnits;
        uint256 otherCommitments;
        uint256 fulfilledAtPublication;
    }

    enum Status { None, Requested, Approved, Completed, Cancelled }

    struct Order {
        address buyer;
        uint64 deadline;
        Status status;
        uint256 units;
        uint256 delivered;
    }

    Resources public resources;
    mapping(uint256 => Order) public orders;
    mapping(bytes32 => bool) public deliveryRecorded;

    event ResourcesPublished(uint64 indexed version, uint64 publishedAt, uint64 expires, uint64 supplyThrough,
        uint256 warehouseUnits, uint16 warehouseLimitBps, uint256 supplyUnits, uint256 otherCommitments);
    event Purchased(address indexed buyer, uint256 units, uint256 cost, uint64 quoteVersion, uint64 resourceVersion);
    event PickupRequested(uint256 indexed id, address indexed buyer, uint256 units, uint64 deadline);
    event PickupApproved(uint256 indexed id);
    event DeliveryRecorded(uint256 indexed id, bytes32 indexed delivery, uint256 units, uint256 remaining);
    event PickupCancelled(uint256 indexed id, uint256 returnedUnits);

    constructor(SugarGoodsToken goods_, IERC20 payment_, IGoodsPriceSource priceSource_, address treasury_,
        address admin, address operations, uint64 pickupDuration_)
    {
        require(treasury_ != address(0) && pickupDuration_ != 0, "Invalid configuration");
        goods = goods_;
        payment = payment_;
        priceSource = priceSource_;
        treasury = treasury_;
        pickupDuration = pickupDuration_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(OPERATIONS_ROLE, operations);
    }

    function publishResources(uint64 version, uint64 expires, uint64 supplyThrough, uint256 warehouseUnits,
        uint16 warehouseLimitBps, uint256 supplyUnits, uint256 otherCommitments) external onlyRole(OPERATIONS_ROLE)
    {
        require(version > resources.version && expires > block.timestamp && supplyThrough >= expires + pickupDuration
            && warehouseLimitBps <= 10_000, "Invalid resource report");
        uint64 publishedAt = uint64(block.timestamp);
        resources = Resources(version, publishedAt, expires, supplyThrough, warehouseUnits, warehouseLimitBps,
            supplyUnits, otherCommitments, fulfilled);
        emit ResourcesPublished(version, publishedAt, expires, supplyThrough, warehouseUnits, warehouseLimitBps,
            supplyUnits, otherCommitments);
    }

    function available() public view returns (uint256) {
        Resources memory report = resources;
        if (block.timestamp >= report.expires || block.timestamp + pickupDuration > report.supplyThrough) return 0;
        uint256 capacity = Math.min(Math.mulDiv(report.warehouseUnits, report.warehouseLimitBps, 10_000), report.supplyUnits);
        uint256 used = outstanding + report.otherCommitments + (fulfilled - report.fulfilledAtPublication);
        return capacity > used ? capacity - used : 0;
    }

    function buy(uint256 units, uint64 quoteVersion, uint64 resourceVersion, uint256 maxCost) external nonReentrant {
        (uint64 version, uint64 publishedAt, uint64 expires, uint256 price, uint256 fee) = priceSource.quote();
        require(version != 0 && version == quoteVersion && publishedAt <= block.timestamp && block.timestamp < expires
            && price != 0, "Invalid or stale quote");
        require(resourceVersion == resources.version && units != 0 && units <= available(), "Insufficient resources");
        uint256 cost = units * (price + fee);
        require(cost <= maxCost, "Price exceeds limit");
        outstanding += units;
        payment.safeTransferFrom(msg.sender, treasury, cost);
        goods.issue(msg.sender, units);
        emit Purchased(msg.sender, units, cost, version, resourceVersion);
    }

    function requestPickup(uint256 units) external nonReentrant returns (uint256 id) {
        require(units != 0, "Zero units");
        id = nextOrder++;
        uint64 deadline = uint64(block.timestamp) + pickupDuration;
        orders[id] = Order(msg.sender, deadline, Status.Requested, units, 0);
        IERC20(address(goods)).safeTransferFrom(msg.sender, address(this), units);
        emit PickupRequested(id, msg.sender, units, deadline);
    }

    function approvePickup(uint256 id) external onlyRole(OPERATIONS_ROLE) {
        Order storage order = orders[id];
        require(order.status == Status.Requested && block.timestamp < order.deadline, "Unavailable order");
        order.status = Status.Approved;
        emit PickupApproved(id);
    }

    function recordDelivery(uint256 id, bytes32 delivery, uint256 units) external onlyRole(OPERATIONS_ROLE) nonReentrant {
        Order storage order = orders[id];
        require(order.status == Status.Approved && block.timestamp <= order.deadline, "Unavailable order");
        require(delivery != 0 && !deliveryRecorded[delivery], "Duplicate delivery");
        uint256 remaining = order.units - order.delivered;
        require(units != 0 && units <= remaining, "Invalid delivery units");
        deliveryRecorded[delivery] = true;
        order.delivered += units;
        outstanding -= units;
        fulfilled += units;
        remaining -= units;
        if (remaining == 0) order.status = Status.Completed;
        goods.retire(units);
        emit DeliveryRecorded(id, delivery, units, remaining);
    }

    function cancelPickup(uint256 id) external nonReentrant {
        Order storage order = orders[id];
        bool operator = hasRole(OPERATIONS_ROLE, msg.sender);
        require(operator || msg.sender == order.buyer, "Wrong buyer");
        require(order.status == Status.Requested ||
            (order.status == Status.Approved && (operator || block.timestamp > order.deadline)), "Cannot cancel");
        order.status = Status.Cancelled;
        uint256 remainder = order.units - order.delivered;
        IERC20(address(goods)).safeTransfer(order.buyer, remainder);
        emit PickupCancelled(id, remainder);
    }
}
