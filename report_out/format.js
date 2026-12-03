/**
 * Report output: formatting helpers.
 *
 * Turns the numbers in a BacktestResult (components/backtest/contract.js)
 * into the text the report shows: gp amounts, percentages, dates and the
 * buy and sell conditions written out in words.
 *
 * Everything is attached to one global object, ReportOut, shared with
 * chart.js and render.js in this folder. Load order:
 *
 *     <script src="../report_out/format.js"></script>
 *     <script src="../report_out/chart.js"></script>
 *     <script src="../report_out/render.js"></script>
 *
 * Classic script (no type="module"), so the site keeps working when opened
 * straight from disk (file://).
 */
(function (root) {
    "use strict";

    const ReportOut = root.ReportOut = root.ReportOut || {};

    // matches the Metric and Operator dropdowns in Report Settings (individual_item/index.html)
    const METRIC_LABELS = Object.freeze({
        price: "Price",
        price_change: "Price change",
        volume: "Trade volume",
        margin: "GE margin",
    });

    const OPERATOR_SYMBOLS = Object.freeze({
        gt: ">",
        lt: "<",
        gte: "≥",
        lte: "≤",
    });

    function isNumber(value) {
        return typeof value === "number" && Number.isFinite(value);
    }

    // 1234567 -> "1,234,567", or "-" when missing
    function formatNumber(value) {
        if (!isNumber(value)) return "-";
        return Math.round(value).toLocaleString();
    }

    // gp amount; cheap items keep up to 2 decimals so small prices still read right.
    // signed adds a "+" in front of gains
    function formatGp(value, signed) {
        if (!isNumber(value)) return "-";
        const digits = Math.abs(value) < 100 ? 2 : 0;
        const text = value.toLocaleString(undefined, { maximumFractionDigits: digits });
        return (signed && value > 0 ? "+" : "") + text + " gp";
    }

    // short gp amount for the stat boxes, the way players write it: 2.8m, 45.2k
    function formatGpShort(value, signed) {
        if (!isNumber(value)) return "-";
        const size = Math.abs(value);
        let text;
        if (size >= 1e9) text = (value / 1e9).toFixed(2) + "b";
        else if (size >= 1e6) text = (value / 1e6).toFixed(2) + "m";
        else if (size >= 1e4) text = (value / 1e3).toFixed(1) + "k";
        else return formatGp(value, signed);
        return (signed && value > 0 ? "+" : "") + text + " gp";
    }

    // percentage with 2 decimals; signed adds a "+" in front of gains
    function formatPercent(value, signed) {
        if (!isNumber(value)) return "-";
        // "|| 0" turns -0 into 0, so a tiny loss doesn't show as "-0.00%"
        const rounded = Math.round(value * 100) / 100 || 0;
        return (signed && rounded > 0 ? "+" : "") + rounded.toFixed(2) + "%";
    }

    // Unix seconds as a date; hourly and 6-hourly steps also show the hour
    function formatTime(seconds, timestep) {
        const date = new Date(seconds * 1000);
        if (timestep === "24h") {
            return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
        }
        return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
    }

    // "Last month" for "1m", using the labels in contract.js when it's loaded
    function windowLabel(windowKey) {
        const windows = root.Backtest && root.Backtest.WINDOWS;
        return windows && windows[windowKey] ? windows[windowKey].label : windowKey;
    }

    // the threshold with its unit: gp, % or a plain count
    function formatThreshold(condition) {
        const threshold = condition.threshold;
        switch (condition.metric) {
            case "price":
            case "margin":
                return formatGp(threshold);
            case "price_change":
                return (threshold > 0 ? "+" : "") + threshold + "%";
            default:
                return formatNumber(threshold);
        }
    }

    // { metric: "price_change", operator: "lt", threshold: -1 } -> "Price change < -1%"
    function describeCondition(condition) {
        const metric = METRIC_LABELS[condition.metric] || condition.metric;
        const operator = OPERATOR_SYMBOLS[condition.operator] || condition.operator;
        return metric + " " + operator + " " + formatThreshold(condition);
    }

    ReportOut.formatNumber = formatNumber;
    ReportOut.formatGp = formatGp;
    ReportOut.formatGpShort = formatGpShort;
    ReportOut.formatPercent = formatPercent;
    ReportOut.formatTime = formatTime;
    ReportOut.windowLabel = windowLabel;
    ReportOut.describeCondition = describeCondition;
})(typeof globalThis !== "undefined" ? globalThis : this);
