/**
 * Backtest condition evaluation (issue #112).
 *
 * Decides, at each step of the price history, whether a list of buy or sell
 * conditions is true. The trade simulation uses this to know when to buy and
 * when to sell.
 *
 * Three functions are added to the global Backtest object:
 *
 *     Backtest.metricValue(series, index, metric, geTax)
 *         The value of one metric at one step, or null when it can't be worked out.
 *
 *     Backtest.evaluateConditions(series, index, conditions, geTax)
 *         true or false for one step.
 *
 *     Backtest.evaluateSeries(series, conditions, geTax)
 *         true or false for every step, as an array the same length as series.
 *
 * series and conditions are the SeriesPoint[] and BacktestCondition[] shapes
 * described in contract.js. geTax is the shared tax function from
 * components/geTax.js (issue #109). It is only used by the "margin" metric,
 * so it can be left out when no condition uses margin. It is passed in rather
 * than read from the global, so this file can be tested on its own;
 * engine.js passes the global geTax.
 *
 * Load order:
 *
 *     <script src="../components/backtest/contract.js"></script>
 *     <script src="../components/backtest/conditions.js"></script>
 *     <script src="../components/backtest/engine.js"></script>
 *
 * Like contract.js, it is a classic script that can also be loaded in Node
 * with require(), so it can be unit tested without a browser.
 *
 * Metrics (all read from one step of the series):
 *
 *   price         the instant-buy price (buyPrice)
 *   volume        items traded in the step (buys + sells)
 *   margin        instant-buy price - instant-sell price - GE tax on the
 *                 instant-buy price. Same formula as the item page and the
 *                 homepage's Best Deals.
 *   price_change  percent change in the instant-buy price compared with the
 *                 step exactly 24 hours earlier. +10 means 10% higher.
 *
 * Missing data: a metric is null when a value it needs is missing, for
 * example a step where nothing was bought (buyPrice is null), or a
 * price_change in the first 24 hours of the window, where there is no
 * earlier step to compare with. A condition whose metric is null is false.
 * In an AND chain that makes the result false; in an OR chain the other
 * conditions can still make it true.
 *
 * Combining rows: rows are read top to bottom, and each row is joined to the
 * result so far by its own AND/OR. There is no AND-before-OR precedence, so
 *
 *     A  OR B  AND C   means   (A OR B) AND C
 *     A AND B  OR  C   means   (A AND B) OR C
 *
 * which is how the Report Settings panel reads.
 */
(function (root) {
    "use strict";

    // In the browser, contract.js has already created the global Backtest.
    // In Node (e.g. unit tests), load the contract with require() instead.
    const isNode = typeof module === "object" && module !== null && typeof module.exports === "object";
    const Backtest = isNode ? require("./contract.js") : root.Backtest;

    if (!Backtest || typeof Backtest.validateConditions !== "function") {
        throw new Error("conditions.js: load components/backtest/contract.js before this file.");
    }

    // price_change compares with the step this many seconds earlier
    const PRICE_CHANGE_LOOKBACK_SECONDS = 24 * 60 * 60;

    // threshold comparisons, keyed by the operator values in contract.js
    const COMPARE = Object.freeze({
        gt:  function (value, threshold) { return value > threshold; },
        lt:  function (value, threshold) { return value < threshold; },
        gte: function (value, threshold) { return value >= threshold; },
        lte: function (value, threshold) { return value <= threshold; },
    });

    function isNumber(value) {
        return typeof value === "number" && Number.isFinite(value);
    }

    // throws when series and index can't be used together
    function checkStep(series, index) {
        if (!Array.isArray(series)) {
            throw new TypeError("series must be an array of SeriesPoint objects.");
        }
        if (!Number.isInteger(index) || index < 0 || index >= series.length) {
            throw new RangeError("index " + index + " is outside the series (0 to " + (series.length - 1) + ").");
        }
    }

    // throws when the conditions break the contract, or use margin without a tax function
    function checkConditions(conditions, geTax) {
        const errors = Backtest.validateConditions(conditions);
        if (errors.length > 0) {
            const error = new Error("Invalid conditions. " + errors.join(" "));
            error.validationErrors = errors;
            throw error;
        }

        const usesMargin = conditions.some(function (condition) { return condition.metric === "margin"; });
        if (usesMargin && typeof geTax !== "function") {
            throw new TypeError("The margin metric needs the geTax function from components/geTax.js. Pass it as the last argument.");
        }
    }

    // index of the step exactly 24 hours before series[index], or -1 if there isn't one
    function findStepADayEarlier(series, index) {
        const targetTime = series[index].time - PRICE_CHANGE_LOOKBACK_SECONDS;

        // the series is oldest first, so walk back until we reach or pass the target time
        for (let earlier = index - 1; earlier >= 0; earlier--) {
            const time = series[earlier].time;
            if (time === targetTime) return earlier;
            if (time < targetTime) return -1;   // a gap in the series: no step at that time
        }

        return -1;   // the window started less than 24 hours before this step
    }

    // metricValue without the argument checks, for use inside loops
    function readMetric(series, index, metric, geTax) {
        const point = series[index];

        switch (metric) {
            case "price":
                return isNumber(point.buyPrice) ? point.buyPrice : null;

            case "volume":
                return isNumber(point.volume) ? point.volume : null;

            case "margin":
                if (!isNumber(point.buyPrice) || !isNumber(point.sellPrice)) return null;
                return point.buyPrice - point.sellPrice - geTax(point.buyPrice);

            case "price_change": {
                if (!isNumber(point.buyPrice)) return null;

                const earlierIndex = findStepADayEarlier(series, index);
                if (earlierIndex === -1) return null;

                const earlierPrice = series[earlierIndex].buyPrice;
                if (!isNumber(earlierPrice) || earlierPrice <= 0) return null;

                // multiply before dividing so whole-number prices give exact
                // percentages (1070 vs 1000 is exactly 7, not 7.000000000000001)
                return (point.buyPrice - earlierPrice) * 100 / earlierPrice;
            }

            default:
                throw new Error("Unknown metric: " + metric);
        }
    }

    // true or false for one condition at one step; a missing value is false
    function conditionHolds(series, index, condition, geTax) {
        const value = readMetric(series, index, condition.metric, geTax);
        if (value === null) return false;
        return COMPARE[condition.operator](value, condition.threshold);
    }

    // evaluateConditions without the argument checks, for use inside loops
    function evaluateChecked(series, index, conditions, geTax) {
        let result = conditionHolds(series, index, conditions[0], geTax);

        for (let row = 1; row < conditions.length; row++) {
            const holds = conditionHolds(series, index, conditions[row], geTax);
            result = conditions[row].join === "and" ? (result && holds) : (result || holds);
        }

        return result;
    }

    /**
     * The value of one metric at one step of the series.
     *
     * @param {SeriesPoint[]} series  Price history, oldest step first.
     * @param {number} index          Which step, from 0 to series.length - 1.
     * @param {"price"|"price_change"|"volume"|"margin"} metric
     * @param {function(number): number} [geTax]  Shared tax function. Required for "margin".
     * @returns {number|null}  The value (gp, %, or items), or null when a value it needs is missing.
     */
    function metricValue(series, index, metric, geTax) {
        checkStep(series, index);
        if (!Backtest.METRICS.includes(metric)) {
            throw new Error("Unknown metric: " + metric + ". Use one of " + Backtest.METRICS.join(", ") + ".");
        }
        if (metric === "margin" && typeof geTax !== "function") {
            throw new TypeError("The margin metric needs the geTax function from components/geTax.js. Pass it as the last argument.");
        }

        return readMetric(series, index, metric, geTax);
    }

    /**
     * Whether a list of conditions is true at one step of the series.
     *
     * @param {SeriesPoint[]} series
     * @param {number} index
     * @param {BacktestCondition[]} conditions  A buy or sell list from BacktestSettings.
     * @param {function(number): number} [geTax]  Required when any condition uses "margin".
     * @returns {boolean}
     * @throws {Error} When a condition is incomplete or invalid. error.validationErrors lists each problem.
     */
    function evaluateConditions(series, index, conditions, geTax) {
        checkStep(series, index);
        checkConditions(conditions, geTax);
        return evaluateChecked(series, index, conditions, geTax);
    }

    /**
     * Whether a list of conditions is true at every step of the series.
     * Checks the conditions once, then evaluates each step.
     *
     * @param {SeriesPoint[]} series
     * @param {BacktestCondition[]} conditions
     * @param {function(number): number} [geTax]  Required when any condition uses "margin".
     * @returns {boolean[]}  One entry per step, in the same order as series.
     * @throws {Error} When a condition is incomplete or invalid. error.validationErrors lists each problem.
     */
    function evaluateSeries(series, conditions, geTax) {
        if (!Array.isArray(series)) {
            throw new TypeError("series must be an array of SeriesPoint objects.");
        }
        checkConditions(conditions, geTax);

        return series.map(function (point, index) {
            return evaluateChecked(series, index, conditions, geTax);
        });
    }

    Backtest.metricValue = metricValue;
    Backtest.evaluateConditions = evaluateConditions;
    Backtest.evaluateSeries = evaluateSeries;

    if (isNode) {
        module.exports = Backtest;
    }
})(typeof globalThis !== "undefined" ? globalThis : this);
