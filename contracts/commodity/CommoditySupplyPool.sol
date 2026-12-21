// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SugarGoodsToken} from "./SugarGoodsToken.sol";

interface ICommoditySeries {
    function pool() external view returns (address);
    function goods() external view returns (SugarGoodsToken);
    function terms() external view returns (bytes32);
}

/// @notice One shared ledger per interchangeable grade, delivery location and window.
/// @dev All weights are kilograms. The attested net output must be available inside
/// the delivery window for every sale during the report's validity period.
contract CommoditySupplyPool is AccessControl, Pausable {
    bytes32 public constant SUPPLY_ROLE = keccak256("SUPPLY_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    bytes32 public immutable grade;
    bytes32 public immutable location;
    uint64 public immutable deliveryWindow;

    struct Report {
        uint64 measuredAt;
        uint64 expires;
        uint64 supplyThrough;
        uint16 warehouseBps;
        uint16 supplyBps;
        uint128 warehouseKg;
        uint128 inventoryKg;
        uint128 netOutputKg;
        uint128 externalObligationsKg; // Legacy and other commitments outside this pool.
        uint256 deliveredAtMeasurement;
        bytes32 evidence;
    }

    Report public report;
    uint256 public version;
    uint256 public outstandingKg;
    uint256 public deliveredKg;
    uint256 public lastDeliveryAt;
    mapping(address => uint256) public kilogramsPerUnit;
    mapping(address => uint256) public seriesOutstandingKg;
    mapping(address => bool) public suspended;
    mapping(bytes32 => bool) public usedEvidence;

    event Registered(address indexed controller, address indexed token, bytes32 indexed terms, uint256 unitKg);
    event SeriesSuspended(address indexed controller, bool suspended);
    event ReportPublished(uint256 indexed version, address indexed publisher, Report data);
    event Reserved(address indexed controller, uint256 indexed version, uint256 kg, bytes32 giftReference);
    event Settled(address indexed controller, bytes32 indexed evidence, uint256 kg, bool delivered);

    constructor(address admin, bytes32 grade_, bytes32 location_, uint64 deliveryWindow_) {
        require(admin != address(0) && grade_ != 0 && location_ != 0 && deliveryWindow_ != 0, "Invalid pool");
        grade = grade_;
        location = location_;
        deliveryWindow = deliveryWindow_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @dev Register vetted, immutable controllers only. Suspending a series must
    /// never remove its existing obligations or disable their settlement.
    function registerSeries(ICommoditySeries controller) external onlyRole(DEFAULT_ADMIN_ROLE) {
        address series = address(controller);
        SugarGoodsToken token = controller.goods();
        require(kilogramsPerUnit[series] == 0 && controller.pool() == address(this)
            && token.controller() == series && keccak256(bytes(token.grade())) == grade
            && token.totalSupply() == 0 && controller.terms() != 0, "Invalid series");
        kilogramsPerUnit[series] = token.kilogramsPerUnit();
        emit Registered(series, address(token), controller.terms(), token.kilogramsPerUnit());
    }

    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) { _unpause(); }

    function suspendSeries(address controller, bool value) external {
        _checkRole(value ? PAUSER_ROLE : DEFAULT_ADMIN_ROLE);
        require(kilogramsPerUnit[controller] != 0, "Unknown series");
        suspended[controller] = value;
        emit SeriesSuspended(controller, value);
    }

    function publishReport(Report calldata data) external onlyRole(SUPPLY_ROLE) {
        require(data.measuredAt != 0 && data.measuredAt >= report.measuredAt && data.measuredAt <= block.timestamp
            && data.expires > block.timestamp && uint256(data.expires) + deliveryWindow <= data.supplyThrough
            && data.warehouseBps <= 10_000 && data.supplyBps <= 10_000, "Invalid report");
        // A refreshed physical snapshot must already account for all deliveries.
        require(data.measuredAt >= lastDeliveryAt && data.deliveredAtMeasurement == deliveredKg, "Stale delivery basis");
        _useEvidence(data.evidence);
        report = data;
        emit ReportPublished(++version, msg.sender, data);
    }

    function availableKg() public view returns (uint256) {
        Report memory data = report;
        if (paused() || block.timestamp >= data.expires) return 0;
        uint256 supply = uint256(data.inventoryKg) + data.netOutputKg;
        uint256 consumed = deliveredKg - data.deliveredAtMeasurement;
        if (consumed >= supply) return 0;
        uint256 cap = Math.min(uint256(data.warehouseKg) * data.warehouseBps / 10_000,
            (supply - consumed) * data.supplyBps / 10_000);
        uint256 obligations = outstandingKg + data.externalObligationsKg;
        return cap > obligations ? cap - obligations : 0;
    }

    function reserve(uint256 units, uint256 reportVersion, bytes32 giftReference) external whenNotPaused {
        uint256 kg = kilogramsPerUnit[msg.sender] * units;
        require(kg != 0 && !suspended[msg.sender], "Inactive series");
        require(reportVersion == version && kg <= availableKg(), "Insufficient supply");
        if (giftReference != 0) _useEvidence(giftReference);
        outstandingKg += kg;
        seriesOutstandingKg[msg.sender] += kg;
        emit Reserved(msg.sender, version, kg, giftReference);
    }

    function settle(uint256 units, bytes32 evidence, bool delivered) external {
        uint256 kg = kilogramsPerUnit[msg.sender] * units;
        require(kg != 0 && kg <= seriesOutstandingKg[msg.sender], "Invalid settlement");
        _useEvidence(evidence);
        seriesOutstandingKg[msg.sender] -= kg;
        outstandingKg -= kg;
        if (delivered) {
            deliveredKg += kg;
            lastDeliveryAt = block.timestamp;
        }
        emit Settled(msg.sender, evidence, kg, delivered);
    }

    function _useEvidence(bytes32 evidence) private {
        require(evidence != 0 && !usedEvidence[evidence], "Invalid or duplicate evidence");
        usedEvidence[evidence] = true;
    }
}
