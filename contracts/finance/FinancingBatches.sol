// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice One settlement currency. Cash subscriptions only, fixed simple interest,
/// non-transferable claims. A maturity date alone never discharges a debt.
contract FinancingBatches is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");
    bytes32 public constant FINANCE_ROLE = keccak256("FINANCE_ROLE");

    enum State { Missing, Offering, Failed, Active, Paid }
    struct Terms {
        bytes32 document;
        address recipient;
        uint64 opens;
        uint64 closes;
        uint64 start;
        uint64 maturity;
        uint32 annualBps;
        uint16 yearDays;
        uint128 minimum;
        uint128 maximum;
    }
    struct Batch {
        State state;
        uint256 subscribed;
        uint256 interest;
        uint256 refunded;
        uint256 principalFunded;
        uint256 interestFunded;
        uint256 principalPaid;
        uint256 interestPaid;
    }
    struct Position {
        uint256 limit;
        uint256 principal;
        uint256 interest;
        uint256 principalPaid;
        uint256 interestPaid;
        bool refunded;
    }

    IERC20 public immutable asset;
    uint256 public immutable principalLimit;
    uint256 public committedPrincipal; // open subscriptions plus active, unpaid principal
    uint256 public outstandingPrincipal;
    uint256 public outstandingInterest;
    uint256 public reservedCash; // escrow, refunds and funded payments awaiting collection
    bool public intakePaused;
    mapping(bytes32 => Terms) public terms;
    mapping(bytes32 => Batch) public batches;
    mapping(bytes32 => mapping(address => Position)) public positions;
    mapping(uint256 => uint256) public dueByUtcDay; // UTC day number, outstanding principal + interest

    event Offered(bytes32 indexed id, bytes32 indexed document, address indexed recipient);
    event LimitSet(bytes32 indexed id, address indexed holder, uint256 limit);
    event Subscribed(bytes32 indexed id, address indexed holder, uint256 newCash);
    event Activated(bytes32 indexed id, uint256 principal, uint256 interest);
    event Failed(bytes32 indexed id, uint256 refundable);
    event Refunded(bytes32 indexed id, address indexed holder, uint256 amount);
    event Funded(bytes32 indexed id, address indexed payer, uint256 principal, uint256 interest);
    event Paid(bytes32 indexed id, address indexed holder, uint256 principal, uint256 interest);
    event IntakePaused(bool paused);

    constructor(IERC20 cash, uint256 limit, address governance, address issuer, address finance) {
        require(address(cash).code.length != 0 && limit > 0, "Invalid currency or limit");
        require(governance != address(0) && issuer != address(0) && finance != address(0)
            && issuer != finance, "Invalid roles");
        asset = cash;
        principalLimit = limit;
        _grantRole(DEFAULT_ADMIN_ROLE, governance);
        _grantRole(ISSUER_ROLE, issuer);
        _grantRole(FINANCE_ROLE, finance);
    }

    function setIntakePaused(bool paused) external onlyRole(DEFAULT_ADMIN_ROLE) {
        intakePaused = paused;
        emit IntakePaused(paused);
    }

    /// @dev The production term is fixed. UTC payment buckets always use real days.
    function _interestDay() internal pure virtual returns (uint256) { return 1 days; }

    function offer(bytes32 id, Terms calldata t) external onlyRole(ISSUER_ROLE) {
        require(!intakePaused && id != 0 && batches[id].state == State.Missing, "Unavailable batch");
        require(t.document != 0 && t.recipient != address(0) && t.recipient != address(this), "Missing terms");
        require(t.opens >= block.timestamp && t.opens < t.closes && t.closes < t.start
            && t.start < t.maturity && (t.maturity - t.start) % _interestDay() == 0, "Invalid dates");
        require(t.minimum > 0 && t.minimum <= t.maximum && t.maximum <= principalLimit && t.yearDays > 0, "Invalid terms");
        terms[id] = t;
        batches[id].state = State.Offering;
        emit Offered(id, t.document, t.recipient);
    }

    function setLimit(bytes32 id, address holder, uint256 limit) external onlyRole(ISSUER_ROLE) {
        require(holder != address(0) && batches[id].state == State.Offering
            && block.timestamp < terms[id].closes, "Offering closed");
        positions[id][holder].limit = limit;
        emit LimitSet(id, holder, limit);
    }

    function _interest(Terms storage t, uint256 amount) private view returns (uint256) {
        uint256 daysHeld = (t.maturity - t.start) / _interestDay();
        return Math.mulDiv(amount, daysHeld * t.annualBps, uint256(t.yearDays) * 10_000);
    }

    function subscribe(bytes32 id, bytes32 acceptedDocument, uint256 amount) external nonReentrant {
        Terms storage t = terms[id];
        Batch storage b = batches[id];
        Position storage p = positions[id][msg.sender];
        require(!intakePaused && b.state == State.Offering && block.timestamp >= t.opens
            && block.timestamp < t.closes && t.document == acceptedDocument, "Offering unavailable");
        require(amount > 0 && p.principal + amount <= p.limit && b.subscribed + amount <= t.maximum
            && committedPrincipal + amount <= principalLimit, "Subscription limit");
        // The batch is the interest basis. Assign indivisible currency units
        // to the subscription crossing each cumulative rounding boundary.
        uint256 interest = _interest(t, b.subscribed + amount);
        p.interest += interest - b.interest;
        b.interest = interest;
        b.subscribed += amount;
        p.principal += amount;
        committedPrincipal += amount;
        _deposit(amount);
        emit Subscribed(id, msg.sender, amount);
    }

    function activate(bytes32 id) external onlyRole(FINANCE_ROLE) nonReentrant {
        Batch storage b = batches[id];
        Terms storage t = terms[id];
        require(!intakePaused && b.state == State.Offering && block.timestamp >= t.closes
            && block.timestamp <= t.start && b.subscribed >= t.minimum, "Cannot activate");
        b.state = State.Active;
        outstandingPrincipal += b.subscribed;
        outstandingInterest += b.interest;
        dueByUtcDay[t.maturity / 1 days] += b.subscribed + b.interest;
        _pay(t.recipient, b.subscribed);
        emit Activated(id, b.subscribed, b.interest);
    }

    /// @dev No operator required if the minimum or activation window was missed.
    function finalizeFailure(bytes32 id) external {
        Batch storage b = batches[id];
        Terms storage t = terms[id];
        require(b.state == State.Offering && block.timestamp >= t.closes &&
            (b.subscribed < t.minimum || block.timestamp > t.start), "Still eligible");
        b.state = State.Failed;
        committedPrincipal -= b.subscribed;
        emit Failed(id, b.subscribed);
    }

    function refund(bytes32 id) external nonReentrant {
        Position storage p = positions[id][msg.sender];
        Batch storage b = batches[id];
        require(b.state == State.Failed && !p.refunded && p.principal > 0, "Refund unavailable");
        p.refunded = true;
        b.refunded += p.principal;
        _pay(msg.sender, p.principal);
        emit Refunded(id, msg.sender, p.principal);
    }

    function fund(bytes32 id, uint256 principal, uint256 interest) external nonReentrant {
        Batch storage b = batches[id];
        require(b.state == State.Active && principal + interest > 0
            && b.principalFunded + principal <= b.subscribed && b.interestFunded + interest <= b.interest, "Invalid funding");
        b.principalFunded += principal;
        b.interestFunded += interest;
        _deposit(principal + interest);
        emit Funded(id, msg.sender, principal, interest);
    }

    function claimable(bytes32 id, address holder) public view returns (uint256 principal, uint256 interest) {
        Batch storage b = batches[id];
        Position storage p = positions[id][holder];
        Terms storage t = terms[id];
        if (b.state != State.Active || block.timestamp < t.maturity) return (0, 0);
        principal = Math.mulDiv(b.principalFunded, p.principal, b.subscribed) - p.principalPaid;
        if (b.interest > 0) interest = Math.mulDiv(b.interestFunded, p.interest, b.interest) - p.interestPaid;
    }

    function claim(bytes32 id) external nonReentrant {
        (uint256 principal, uint256 interest) = claimable(id, msg.sender);
        require(principal + interest > 0, "Nothing payable");
        Position storage p = positions[id][msg.sender];
        Batch storage b = batches[id];
        p.principalPaid += principal;
        p.interestPaid += interest;
        b.principalPaid += principal;
        b.interestPaid += interest;
        committedPrincipal -= principal;
        outstandingPrincipal -= principal;
        outstandingInterest -= interest;
        dueByUtcDay[terms[id].maturity / 1 days] -= principal + interest;
        if (b.principalPaid == b.subscribed && b.interestPaid == b.interest) b.state = State.Paid;
        _pay(msg.sender, principal + interest);
        emit Paid(id, msg.sender, principal, interest);
    }

    /// @notice Excludes funded-but-uncollected amounts, which stay in reservedCash.
    function overdue(bytes32 id) external view returns (uint256) {
        Batch storage b = batches[id];
        if (b.state != State.Active || block.timestamp <= terms[id].maturity) return 0;
        return b.subscribed - b.principalFunded + b.interest - b.interestFunded;
    }

    function _deposit(uint256 amount) private {
        uint256 beforeBalance = asset.balanceOf(address(this));
        asset.safeTransferFrom(msg.sender, address(this), amount);
        require(asset.balanceOf(address(this)) == beforeBalance + amount, "Incomplete deposit");
        reservedCash += amount;
    }

    function _pay(address to, uint256 amount) private {
        reservedCash -= amount;
        uint256 beforeBalance = asset.balanceOf(to);
        asset.safeTransfer(to, amount);
        require(asset.balanceOf(to) == beforeBalance + amount && asset.balanceOf(address(this)) >= reservedCash,
            "Incomplete payment");
    }
}
