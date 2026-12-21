// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {SugarCalendar} from "../issuance/SugarCalendar.sol";
import {SugarFixedSupply} from "../issuance/SugarFixedSupply.sol";

/// @notice One SUGAR program and one USD payment asset. A period is identified by
/// its first UTC midnight. Historical distributors retain their own claims.
contract QuarterlyDividendDistributor is ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant RULE = keccak256("SWEET_RWA_QUARTERLY_V1");
    IERC20 public immutable asset;
    SugarFixedSupply public immutable equity;
    uint256 public immutable cent;
    address public immutable admin;
    address public immutable finance;
    address public immutable publisher;
    uint64 public firstDay;
    uint64 public nextStart;
    uint256 public outstanding;

    // Only received payment tokens are allocated. No operating accounts,
    // profit policy or private financial statements are required on-chain.
    uint256 public accounted;
    mapping(uint64 => uint256) public cashHeld;

    struct Settlement {
        uint64 starts;
        uint64 ends;
        bytes32 evidence;
        bytes32 pointsRoot;
        uint256 fundedCash;
        uint256 basePoints;
        uint256 rewardPoints;
        uint256 baseAllocated;
        uint256 rewardAllocated;
    }

    struct Ledger {
        uint256 baseAllocated;
        uint256 rewardAllocated;
        uint256 baseRemaining;
        uint256 rewardRemaining;
        uint256 overpaid;
    }

    struct Amounts {
        uint256 base;
        uint256 reward;
    }

    struct Correction {
        uint64 starts;
        address beneficiary;
        uint64 revision;
        Amounts revised;
        bytes32 reason;
    }

    mapping(uint64 => Settlement) private _periods;
    mapping(uint64 => Ledger) public ledgers;
    mapping(bytes32 => bool) public usedEvidence;
    mapping(uint64 => mapping(address => uint256)) public paid;
    mapping(uint64 => mapping(address => uint64)) public revision;
    mapping(uint64 => mapping(address => Amounts)) public corrected;
    bytes32 public settlementApproval;
    mapping(uint64 => mapping(address => bytes32)) public correctionApproval;

    event OpeningScheduled(uint64 startsAt, uint64 firstDay);
    event Deposited(uint64 indexed starts, address indexed asset, uint256 amount, uint256 held);
    event RemainderReturned(uint64 indexed starts, uint256 amount);
    event SettlementApproved(uint64 indexed starts, bytes32 commitment);
    event Published(uint64 indexed starts, uint64 ends, bytes32 indexed evidence, bytes32 pointsRoot,
        bytes32 rule, uint256 fundedCash, uint256 baseAllocated, uint256 rewardAllocated);
    event CorrectionApproved(uint64 indexed starts, address indexed beneficiary, bytes32 commitment);
    event Corrected(uint64 indexed starts, address indexed beneficiary, uint64 revision,
        bytes32 reason, uint256 base, uint256 reward, uint256 paid, uint256 overpaid);
    event Claimed(uint64 indexed starts, address indexed beneficiary, uint256 amount, uint256 cumulativePaid);

    constructor(IERC20Metadata usd, SugarFixedSupply equity_, address admin_, address finance_, address publisher_) {
        require(address(equity_).code.length != 0 && address(usd) != address(equity_), "Invalid assets");
        uint8 decimals = usd.decimals();
        require(decimals >= 2 && decimals <= 18, "Unsupported USD decimals");
        require(admin_ != address(0) && finance_ != address(0) && publisher_ != address(0), "Missing configuration");
        require(admin_ != finance_ && admin_ != publisher_ && finance_ != publisher_, "Separate roles required");
        asset = usd;
        equity = equity_;
        cent = uint256(10) ** (decimals - 2);
        admin = admin_;
        finance = finance_;
        publisher = publisher_;
    }

    function tge() public view returns (uint64) {
        return equity.tgeTimestamp();
    }

    /// @dev The initial quarter may be short. Never round the opening backwards.
    function scheduleOpening(uint64 start) external {
        require(msg.sender == admin && firstDay == 0, "Opening unavailable");
        require(tge() != 0 && block.timestamp >= tge() && (start == 0 || start >= block.timestamp), "Before TGE or in past");
        uint64 effective = start == 0 ? SafeCast.toUint64(block.timestamp) : start;
        firstDay = _firstDay(effective);
        nextStart = firstDay;
        emit OpeningScheduled(effective, firstDay);
    }

    function _firstDay(uint64 effective) internal pure virtual returns (uint64) {
        return SafeCast.toUint64(Math.ceilDiv(effective, 1 days) * 1 days);
    }

    function nextEnd() public view returns (uint64) {
        return nextStart == 0 ? 0 : _periodEnd(nextStart);
    }

    function _periodEnd(uint64 starts) internal pure virtual returns (uint64) {
        uint256 day = starts / 1 days;
        uint256 end = SugarCalendar.yearStart(SugarCalendar.yearAtDay(day) + 1);
        // April, July and October start a fixed number of days before next January.
        if (day < end - 275) end -= 275;
        else if (day < end - 184) end -= 184;
        else if (day < end - 92) end -= 92;
        return SafeCast.toUint64(end * 1 days);
    }

    function periods(uint64 starts) external view returns (Settlement memory) {
        return _periods[starts];
    }

    /// @notice Website summary. Report original deposits separately from
    /// cumulative payments, adjusted liabilities and cash still held.
    function disclosure(uint64 starts) external view returns (
        Settlement memory published, Ledger memory current, uint256 totalPaid,
        uint256 unpaid, uint256 held, uint256 freeRemainder
    ) {
        published = _periods[starts];
        require(published.ends != 0, "Unpublished quarter");
        current = ledgers[starts];
        unpaid = current.baseRemaining + current.rewardRemaining;
        totalPaid = current.baseAllocated + current.rewardAllocated - unpaid + current.overpaid;
        held = cashHeld[starts];
        freeRemainder = held - unpaid;
    }

    /// @dev One leaf per beneficiary. Build sorted-pair Merkle proofs using the
    /// full-quarter point sums, not display-rounded values or daily cash shares.
    function leaf(uint64 starts, address beneficiary, uint256 basePoints, uint256 rewardPoints)
        public view returns (bytes32)
    {
        return keccak256(bytes.concat(keccak256(abi.encode(
            block.chainid, address(this), address(asset), RULE, starts, beneficiary, basePoints, rewardPoints
        ))));
    }

    function _budgets(uint256 cash) private pure returns (Amounts memory) {
        uint256 base = Math.mulDiv(cash, 3, 10);
        return Amounts(base, cash - base);
    }

    function _checkAllocation(Settlement memory s, uint256 base, uint256 reward) private view {
        Amounts memory budget = _budgets(s.fundedCash);
        require(base <= budget.base && reward <= budget.reward, "Pool budget exceeded");
        require(base % cent == 0 && reward % cent == 0, "Fractional cent");
        require((s.basePoints != 0 || base == 0) && (s.rewardPoints != 0 || reward == 0), "Empty pool");
    }

    function unallocated(uint64 starts) external view returns (uint256 base, uint256 reward) {
        Amounts memory budget = _budgets(_periods[starts].fundedCash);
        Ledger storage ledger = ledgers[starts];
        return (budget.base - ledger.baseAllocated, budget.reward - ledger.rewardAllocated);
    }

    /// @notice Finance can fund the current period in instalments. A transfer
    /// already made by a team wallet may instead be assigned with recordTransfer.
    function deposit(uint64 starts, uint256 amount) external nonReentrant {
        require(msg.sender == finance, "Finance required");
        uint256 beforeFunding = asset.balanceOf(address(this));
        asset.safeTransferFrom(msg.sender, address(this), amount);
        require(asset.balanceOf(address(this)) == beforeFunding + amount, "Incomplete funding");
        _recordCash(starts, amount);
    }

    /// @dev Unassigned transfers never dilute a quarter or consume prior claims.
    function recordTransfer(uint64 starts, uint256 amount) external nonReentrant {
        require(msg.sender == finance, "Finance required");
        require(asset.balanceOf(address(this)) >= accounted + amount, "No unassigned funding");
        _recordCash(starts, amount);
    }

    function _recordCash(uint64 starts, uint256 amount) private {
        require(amount > 0 && firstDay != 0 && (starts == nextStart || _periods[starts].ends != 0), "Invalid deposit");
        cashHeld[starts] += amount;
        accounted += amount;
        if (starts == nextStart) delete settlementApproval;
        emit Deposited(starts, address(asset), amount, cashHeld[starts]);
    }

    /// @notice Keep empty pools and cent dust separate until explicitly returned.
    /// Additional deposits after publication can only back corrections, never change D.
    function returnRemainder(uint64 starts) external nonReentrant {
        require(msg.sender == finance && _periods[starts].ends != 0, "Return unavailable");
        Ledger storage ledger = ledgers[starts];
        uint256 amount = cashHeld[starts] - ledger.baseRemaining - ledger.rewardRemaining;
        require(amount != 0, "No remainder");
        _send(starts, finance, amount);
        emit RemainderReturned(starts, amount);
    }

    function approveSettlement(Settlement calldata s) external {
        require(msg.sender == finance, "Finance required");
        require(firstDay != 0 && s.starts == nextStart && s.ends == nextEnd() && s.ends <= block.timestamp, "Invalid quarter");
        require(s.evidence != 0 && !usedEvidence[s.evidence], "Missing or reused evidence");
        require(s.fundedCash == cashHeld[s.starts], "Deposit mismatch");
        require(s.basePoints >= s.rewardPoints && (s.pointsRoot == 0) == (s.basePoints == 0), "Invalid point totals");
        _checkAllocation(s, s.baseAllocated, s.rewardAllocated);
        settlementApproval = keccak256(abi.encode(s));
        emit SettlementApproved(s.starts, settlementApproval);
    }

    function publish(Settlement calldata s) external nonReentrant {
        require(msg.sender == publisher && settlementApproval == keccak256(abi.encode(s)), "Settlement not approved");
        delete settlementApproval;
        usedEvidence[s.evidence] = true;
        _periods[s.starts] = s;
        nextStart = s.ends;
        ledgers[s.starts] = Ledger(s.baseAllocated, s.rewardAllocated, s.baseAllocated, s.rewardAllocated, 0);
        require(s.fundedCash == cashHeld[s.starts] && asset.balanceOf(address(this)) >= accounted, "Deposit mismatch");
        outstanding += s.baseAllocated + s.rewardAllocated;
        emit Published(s.starts, s.ends, s.evidence, s.pointsRoot, RULE, s.fundedCash, s.baseAllocated, s.rewardAllocated);
    }

    function _share(uint256 budget, uint256 points, uint256 total) private view returns (uint256) {
        return total == 0 ? 0 : Math.mulDiv(budget, points, total) / cent * cent;
    }

    function _allocation(uint64 starts, address wallet, uint256 basePoints, uint256 rewardPoints, bytes32[] calldata proof)
        private view returns (Amounts memory)
    {
        Settlement storage s = _periods[starts];
        require(s.pointsRoot != 0 && basePoints <= s.basePoints && rewardPoints <= s.rewardPoints &&
            rewardPoints <= basePoints, "Invalid points");
        require(MerkleProof.verifyCalldata(proof, s.pointsRoot, leaf(starts, wallet, basePoints, rewardPoints)), "Invalid proof");
        if (revision[starts][wallet] != 0) return corrected[starts][wallet];
        Amounts memory budget = _budgets(s.fundedCash);
        return Amounts(_share(budget.base, basePoints, s.basePoints), _share(budget.reward, rewardPoints, s.rewardPoints));
    }

    // Prior payments offset the combined entitlement. For the outstanding pool
    // breakdown only, credit them to base first and then to reward.
    function _due(Amounts memory a, uint256 sent) private pure returns (Amounts memory, uint256 excess) {
        uint256 baseCredit = Math.min(sent, a.base);
        uint256 rewardCredit = Math.min(sent - baseCredit, a.reward);
        return (Amounts(a.base - baseCredit, a.reward - rewardCredit), sent - baseCredit - rewardCredit);
    }

    function claim(uint64 starts, uint256 basePoints, uint256 rewardPoints, bytes32[] calldata proof) external nonReentrant {
        Amounts memory a = _allocation(starts, msg.sender, basePoints, rewardPoints, proof);
        (Amounts memory due,) = _due(a, paid[starts][msg.sender]);
        uint256 amount = due.base + due.reward;
        require(amount != 0, "Nothing due");
        Ledger storage ledger = ledgers[starts];
        require(due.base <= ledger.baseRemaining && due.reward <= ledger.rewardRemaining, "Exceeds period funding");
        ledger.baseRemaining -= due.base;
        ledger.rewardRemaining -= due.reward;
        paid[starts][msg.sender] += amount;
        outstanding -= amount;
        _send(starts, msg.sender, amount);
        emit Claimed(starts, msg.sender, amount, paid[starts][msg.sender]);
    }

    function approveCorrection(Correction calldata c) external {
        require(msg.sender == finance, "Finance required");
        require(_periods[c.starts].pointsRoot != 0 && c.beneficiary != address(0) && c.reason != 0, "Invalid correction");
        require(c.revision == revision[c.starts][c.beneficiary] + 1, "Wrong revision");
        _checkAllocation(_periods[c.starts], c.revised.base, c.revised.reward);
        bytes32 approval = keccak256(abi.encode(c, paid[c.starts][c.beneficiary]));
        correctionApproval[c.starts][c.beneficiary] = approval;
        emit CorrectionApproved(c.starts, c.beneficiary, approval);
    }

    /// @dev Corrections retain the original proof and only replace the named
    /// wallet's cumulative amounts. A payment after review requires fresh approval.
    function correct(Correction calldata c, uint256 basePoints, uint256 rewardPoints, bytes32[] calldata proof)
        external nonReentrant
    {
        uint256 sent = paid[c.starts][c.beneficiary];
        require(msg.sender == publisher && correctionApproval[c.starts][c.beneficiary] == keccak256(abi.encode(c, sent)),
            "Correction not approved");
        Amounts memory old = _allocation(c.starts, c.beneficiary, basePoints, rewardPoints, proof);
        delete correctionApproval[c.starts][c.beneficiary];
        revision[c.starts][c.beneficiary] = c.revision;
        corrected[c.starts][c.beneficiary] = c.revised;
        uint256 excess = _adjust(c, old, sent);
        _emitCorrection(c, sent, excess);
    }

    function _adjust(Correction calldata c, Amounts memory old, uint256 sent) private returns (uint256) {
        Ledger storage ledger = ledgers[c.starts];
        ledger.baseAllocated = ledger.baseAllocated - old.base + c.revised.base;
        ledger.rewardAllocated = ledger.rewardAllocated - old.reward + c.revised.reward;
        _checkAllocation(_periods[c.starts], ledger.baseAllocated, ledger.rewardAllocated);
        (Amounts memory previous, uint256 oldExcess) = _due(old, sent);
        (Amounts memory due, uint256 excess) = _due(c.revised, sent);
        ledger.baseRemaining = ledger.baseRemaining - previous.base + due.base;
        ledger.rewardRemaining = ledger.rewardRemaining - previous.reward + due.reward;
        ledger.overpaid = ledger.overpaid - oldExcess + excess;
        require(ledger.baseRemaining + ledger.rewardRemaining <= cashHeld[c.starts], "Fund correction first");
        outstanding = outstanding - previous.base - previous.reward + due.base + due.reward;
        return excess;
    }

    function _emitCorrection(Correction calldata c, uint256 sent, uint256 excess) private {
        emit Corrected(c.starts, c.beneficiary, c.revision, c.reason, c.revised.base, c.revised.reward, sent, excess);
    }

    function _send(uint64 starts, address to, uint256 amount) private {
        cashHeld[starts] -= amount;
        accounted -= amount;
        uint256 beforePayment = asset.balanceOf(to);
        asset.safeTransfer(to, amount);
        require(asset.balanceOf(to) == beforePayment + amount && asset.balanceOf(address(this)) >= accounted,
            "Incomplete payment");
    }
}
