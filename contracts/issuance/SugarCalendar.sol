// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @dev Gregorian months in UTC. Preserve the time of day and clamp to the last
/// day of the destination month. Each new term starts at the previous boundary.
library SugarCalendar {
    function addMonths(uint256 timestamp, uint256 months) internal pure returns (uint256) {
        uint256 day = timestamp / 1 days;
        uint256 year = yearAtDay(day);
        day -= yearStart(year);
        uint256 month;
        while (day >= _length(year, month)) {
            day -= _length(year, month);
            ++month;
        }
        month += months;
        year += month / 12;
        month %= 12;
        uint256 length = _length(year, month);
        if (day >= length) day = length - 1;
        for (uint256 i; i < month; ++i) day += _length(year, i);
        return (yearStart(year) + day) * 1 days + timestamp % 1 days;
    }

    function yearAtDay(uint256 day) internal pure returns (uint256 year) {
        year = 1970 + day * 400 / 146097; // 400-year Gregorian cycle
        if (yearStart(year) > day) --year;
        else if (yearStart(year + 1) <= day) ++year;
    }

    /// @dev Days since 1970-01-01. There were 477 leap years before 1970.
    function yearStart(uint256 year) internal pure returns (uint256) {
        uint256 previous = year - 1;
        return (year - 1970) * 365 + previous / 4 - previous / 100 + previous / 400 - 477;
    }

    function _length(uint256 year, uint256 month) private pure returns (uint256) {
        if (month == 1) return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) ? 29 : 28;
        return month == 3 || month == 5 || month == 8 || month == 10 ? 30 : 31;
    }
}
