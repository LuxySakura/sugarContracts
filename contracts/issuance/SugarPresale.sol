// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {PresaleV2} from "../PresaleV2.sol";
import {PresaleV2Continuation} from "../PresaleV2Continuation.sol";
import {SugarScheduledVesting} from "./SugarScheduledVesting.sol";
import {SugarFixedSupply} from "./SugarFixedSupply.sol";
import {HistoricalPresaleAdapter} from "./HistoricalPresaleAdapter.sol";

/// @notice The sole active round is controlled by the administrator.
/// Historical and cash purchases share each round's pSUGAR quota.
contract SugarPresale is PresaleV2 {
    struct Setup { address admin; address registrar; address previousFifth; }

    struct OfflinePayment {
        bytes32 businessId;
        bytes32 paymentRef;
        address beneficiary;
        uint256 usd6;
    }

    address public immutable registrar;
    address public immutable previousFifth;
    uint256 public immutable priorFifthSold;
    uint256 public saleClosedAt;
    event SaleClosed(uint256 timestamp, uint256 totalFifthSold);
    bool public historyFinal;
    uint256 public pendingCount;
    event HistoryFinalized(address indexed source, uint256 total);
    mapping(bytes32 => bytes32) public pending;
    mapping(bytes32 => bool) public businessRecorded;
    mapping(bytes32 => bool) public paymentRecorded;

    event PriorFifthImported(address indexed source, uint256 sold);
    event OfflineProposed(bytes32 indexed businessId, bytes32 indexed paymentRef, address indexed beneficiary, uint256 usd6);
    event OfflineCancelled(bytes32 indexed businessId, bytes32 indexed paymentRef);
    event OfflineApproved(bytes32 indexed businessId, bytes32 indexed paymentRef, address indexed beneficiary,
        uint256 usd6, uint256 tokens);

    constructor(address token, address usdt_, address usdc_, address feed, address vesting_,
        LegacySnapshot memory snapshot, Setup memory setup, uint256 maxPriceAge, RoundConfig[5] memory configs)
        PresaleV2(token, usdt_, usdc_, feed, vesting_, snapshot, setup.admin, maxPriceAge, configs, ROUND_CAP)
    {
        require(setup.registrar != address(0) && setup.registrar != setup.admin, "Separate approval required");
        require(configs[4].startTime == 0 && configs[4].endTime == 0, "Administrator window only");
        require(vesting_ != address(0) && SugarFixedSupply(token).presaleVault() == vesting_, "Formal vault required");
        registrar = setup.registrar;
        previousFifth = setup.previousFifth;
        uint256 sold = setup.previousFifth == address(0) ? 0 : _closedSales(setup.previousFifth);
        priorFifthSold = sold;
        rounds[5].totalSold = sold;
        totalTokensSold += sold;
        emit PriorFifthImported(previousFifth, sold);
    }

    /// @notice All imported credits must be in the actual claim proxy before
    /// opening. Online sales were included in the original statistics; only
    /// verified cash rows can increment them.
    function finalizeHistory() external onlyOwner {
        require(!historyFinal && vesting.presale() == address(this), "History unavailable");
        SugarScheduledVesting vault = SugarScheduledVesting(address(vesting));
        address source = vault.historicalSource();
        if (source == address(0)) {
            require(totalTokensSold == 0, "Missing historical buyers");
        } else {
            HistoricalPresaleAdapter book = HistoricalPresaleAdapter(source);
            require(book.outstanding() == 0, "Load all buyers first");
            for (uint8 round = 1; round <= 5; ++round) {
                uint256 loaded = book.registeredTotals(round - 1);
                require(loaded == vault.roundTotalAllocated(round)
                    && book.onlineTotals(round - 1) == rounds[round].totalSold, "Round mismatch");
                totalTokensSold += loaded - rounds[round].totalSold;
                rounds[round].totalSold = loaded;
            }
        }
        require(totalTokensSold == vault.totalAllocated(), "Incomplete book");
        historyFinal = true;
        emit HistoryFinalized(source, totalTokensSold);
    }

    function startRound(uint8 round, uint256 price) public override onlyOwner {
        require(historyFinal, "Finalize history first");
        require(rounds[5].totalSold < FIFTH_CAP, "Round sold out");
        super.startRound(round, price);
    }

    function _inventoryReady(uint8) internal view override returns (bool) {
        return SugarFixedSupply(address(saleToken)).presaleVault() == address(vesting)
            && SugarFixedSupply(address(saleToken)).tgeTimestamp() == 0;
    }

    /// @dev Before TGE the entitlement is a receipt only. The issuer funds
    /// every outstanding receipt in the same transaction that sets TGE.
    function _fundAllocation(uint256) internal pure override {}

    /// @notice Only explicit closure is final. Pauses never start vesting.
    function closeSale() external onlyOwner {
        require(historyFinal && pendingCount == 0, "Reconcile pending records");
        require(!_roundHasEnded(5), "Round ended");
        saleClosedAt = block.timestamp;
        rounds[5].isActive = false;
        emit SaleClosed(saleClosedAt, rounds[5].totalSold);
    }

    function _roundHasEnded(uint8 round) internal view override returns (bool) {
        return round == 5 ? saleClosedAt != 0 : super._roundHasEnded(round);
    }

    function _closedSales(address previous) private view returns (uint256) {
        PresaleV2 prior = PresaleV2(previous);
        (, uint256 cutoff) = prior.roundWindows(5);
        if (cutoff == 0) cutoff = PresaleV2Continuation(previous).saleClosedAt();
        require(cutoff != 0 && block.timestamp >= cutoff, "Prior sale not final");
        require(address(prior.vesting()) != address(0) && prior.vesting().presale() == previous,
            "Prior sale superseded");
        (uint256 price, uint256 sold, uint256 cap,) = prior.rounds(5);
        require(price == ROUND_FIVE_PRICE && cap == ROUND_CAP && sold <= cap, "Prior sale mismatch");
        return sold;
    }

    /// @dev A proposal reserves identifiers, not tokens. Approval must still
    /// meet the same open-sale, price and cap checks as an online sale.
    function proposeOffline(OfflinePayment calldata p) external {
        require(msg.sender == registrar && msg.sender != owner(), "Registrar required");
        require(isRoundOpen(), "Round not open");
        require(p.businessId != 0 && p.paymentRef != 0 && p.usd6 != 0 && p.beneficiary != address(0)
            && p.beneficiary != address(this) && p.beneficiary != address(vesting)
            && p.beneficiary != address(saleToken)
            && p.beneficiary != address(SugarScheduledVesting(address(vesting)).receiptToken()), "Invalid payment");
        require(!businessRecorded[p.businessId] && !paymentRecorded[p.paymentRef], "Duplicate payment");
        require(_tokensForUsd6(p.usd6) <= FIFTH_CAP - rounds[5].totalSold, "Round cap exceeded");
        address source = SugarScheduledVesting(address(vesting)).historicalSource();
        if (source != address(0)) {
            HistoricalPresaleAdapter history = HistoricalPresaleAdapter(source);
            require(!history.businessRecorded(p.businessId) && !history.paymentRecorded(p.paymentRef), "Historical payment");
        }
        ++pendingCount;
        businessRecorded[p.businessId] = true;
        paymentRecorded[p.paymentRef] = true;
        pending[p.businessId] = keccak256(abi.encode(p));
        emit OfflineProposed(p.businessId, p.paymentRef, p.beneficiary, p.usd6);
    }

    function _consumeProposal(OfflinePayment calldata p) private {
        require(pending[p.businessId] == keccak256(abi.encode(p)), "Proposal mismatch");
        delete pending[p.businessId];
        --pendingCount;
    }

    function cancelOffline(OfflinePayment calldata p) external {
        require(msg.sender == owner() || msg.sender == registrar, "Cannot cancel");
        _consumeProposal(p);
        delete businessRecorded[p.businessId];
        delete paymentRecorded[p.paymentRef];
        emit OfflineCancelled(p.businessId, p.paymentRef);
    }

    function approveOffline(OfflinePayment calldata p) external onlyOwner nonReentrant {
        require(msg.sender != registrar, "Separate approval required");
        require(isRoundOpen(), "Round not open");
        _consumeProposal(p);
        uint256 tokens = _tokensForUsd6(p.usd6);
        _recordPurchase(p.beneficiary, tokens);
        _allocateTokens(p.beneficiary, tokens, p.usd6, "OFFLINE_USD6");
        emit OfflineApproved(p.businessId, p.paymentRef, p.beneficiary, p.usd6, tokens);
    }
}
