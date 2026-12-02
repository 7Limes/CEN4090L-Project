/**
 * Backtest trade simulation (part of issue #107).
 *
 * Walks the price history one step at a time and decides when the strategy
 * buys and sells, using Backtest.evaluateSeries (conditions.js, issue #112)
 * for the buy and sell signals.
 *
 *     const end = Backtest.simulate(series, settings, item, geTax);
 *     // end.trades, end.cash, end.openQuantity, end.openCost
 *
 * series and settings are the SeriesPoint[] and BacktestSettings shapes from
 * contract.js. item is the item's entry from the prices API's /mapping list;
 * only item.limit (the GE buy limit) is used. geTax is the shared tax
 * function from components/geTax.js.
 *
 * Rules:
 *
 *   One position at a time. Not holding and the buy conditions are true:
 *   buy. Holding and the sell conditions are true: sell everything. A step
 *   does at most one of the two, so the earliest a sale can happen is the
 *   step after the buy.
 *
 *   Prices. Buys fill at the step's instant-buy price (buyPrice) and sales at
 *   its instant-sell price (sellPrice), the prices someone trading right away
 *   would get. A step whose price for that side is null is skipped.
 *
 *   Quantity bought is the smallest of:
 *     - what the cash affords
 *     - what the GE buy limit allows (see below)
 *     - the items traded in that step (series volume); a backtest can't buy
 *       more than the whole market traded. This also keeps every position
 *       small enough to sell within one step.
 *   When that is 0, nothing is bought.
 *
 *   GE buy limit. The game allows item.limit items per 4 hours, counted from
 *   the first purchase. On 1h steps that timer is tracked exactly, so buying
 *   the full limit, selling and buying again within 4 hours is capped. A 6h
 *   step allows one fresh limit, and a 24h step allows six (one per 4 hours).
 *   Items without a known limit are capped by cash and volume only.
 *
 *   GE tax. Every sale pays geTax(sellPrice) per item.
 *
 *   End of the window. A position still open at the end is not sold. Its
 *   size and cost are returned, and summarize() values it.
 *
 * Load order:
 *
 *     <script src="../components/geTax.js"></script>
 *     <script src="../components/backtest/contract.js"></script>
 *     <script src="../components/backtest/conditions.js"></script>
 *     <script src="../components/backtest/simulate.js"></script>
 *
 * Like contract.js, it is a classic script that can also be loaded in Node
 * with require(), so it can be unit tested without a browser.
 */
(function (root) {
    "use strict";

    // In the browser, contract.js and conditions.js have already filled in the global Backtest.
    // In Node (e.g. unit tests), load them with require() instead.
    const isNode = typeof module === "object" && module !== null && typeof module.exports === "object";
    const Backtest = isNode ? require("./conditions.js") : root.Backtest;

    if (!Backtest || typeof Backtest.evaluateSeries !== "function") {
        throw new Error("simulate.js: load components/backtest/contract.js and conditions.js before this file.");
    }

    // the GE buy limit timer, in seconds
    const BUY_LIMIT_RESET_SECONDS = 4 * 60 * 60;

    function isPrice(value) {
        return typeof value === "number" && Number.isFinite(value) && value > 0;
    }

    function hasLimit(item) {
        return !!item && typeof item.limit === "number" && Number.isFinite(item.limit) && item.limit > 0;
    }

    function checkInputs(series, settings, geTax) {
        if (!Array.isArray(series)) {
            throw new TypeError("series must be an array of SeriesPoint objects.");
        }
        if (!settings || !Backtest.WINDOWS[settings.window]) {
            throw new TypeError("settings must be a BacktestSettings object with a valid window.");
        }
        if (typeof geTax !== "function") {
            throw new TypeError("simulate needs the geTax function from components/geTax.js.");
        }
    }

    /**
     * Keeps track of the GE buy limit across steps.
     * @param {Object} item  /mapping entry; item.limit is the limit per 4 hours.
     * @param {number} stepSeconds  Length of one step.
     */
    function createBuyLimit(item, stepSeconds) {
        // how many 4-hour limits fit in one step: 1 for 1h and 6h steps, 6 for 24h steps
        const limitsPerStep = Math.max(1, Math.floor(stepSeconds / BUY_LIMIT_RESET_SECONDS));
        let timerStart = null;    // time of the first purchase in the current 4-hour timer
        let boughtSinceStart = 0;

        function timerRunning(time) {
            return timerStart !== null && time < timerStart + BUY_LIMIT_RESET_SECONDS;
        }

        return {
            // most items that can be bought at this step
            allowance: function (time) {
                if (!hasLimit(item)) return Infinity;
                const used = timerRunning(time) ? boughtSinceStart : 0;
                return Math.max(0, item.limit * limitsPerStep - used);
            },
            // records a purchase
            record: function (time, quantity) {
                if (timerRunning(time)) {
                    boughtSinceStart += quantity;
                }
                else {
                    timerStart = time;
                    boughtSinceStart = quantity;
                }
            },
        };
    }

    // how many items to buy at one step, following the rules at the top of the file
    function buyQuantity(point, cash, buyLimit) {
        const affordable = Math.floor(cash / point.buyPrice);
        const traded = typeof point.volume === "number" && point.volume > 0 ? Math.floor(point.volume) : 0;
        return Math.max(0, Math.min(affordable, buyLimit.allowance(point.time), traded));
    }

    /**
     * Simulates the strategy over the price history.
     *
     * @param {SeriesPoint[]} series  Oldest step first.
     * @param {BacktestSettings} settings  Valid settings (see Backtest.validateSettings).
     * @param {{limit?: number}} item  /mapping entry for the item.
     * @param {function(number): number} geTax  Shared tax function.
     * @returns {{trades: Trade[], cash: number, openQuantity: number, openCost: number}}
     *     trades oldest first; cash left at the end; items still held and what they cost (0 and 0 when none).
     */
    function simulate(series, settings, item, geTax) {
        checkInputs(series, settings, geTax);

        const stepSeconds = Backtest.WINDOWS[settings.window].stepSeconds;
        const buySignals = Backtest.evaluateSeries(series, settings.buy, geTax);
        const sellSignals = Backtest.evaluateSeries(series, settings.sell, geTax);
        const buyLimit = createBuyLimit(item, stepSeconds);

        const trades = [];
        let cash = settings.budget;
        let held = 0;
        let openCost = 0;

        for (let index = 0; index < series.length; index++) {
            const point = series[index];

            if (held === 0) {
                if (!buySignals[index] || !isPrice(point.buyPrice)) continue;

                const quantity = buyQuantity(point, cash, buyLimit);
                if (quantity < 1) continue;

                const cost = quantity * point.buyPrice;
                cash -= cost;
                held = quantity;
                openCost = cost;
                buyLimit.record(point.time, quantity);

                trades.push({
                    time: point.time, side: "buy", quantity: quantity,
                    price: point.buyPrice, tax: 0, cashAfter: cash,
                });
            }
            else {
                if (!sellSignals[index] || !isPrice(point.sellPrice)) continue;

                const tax = held * geTax(point.sellPrice);
                cash += held * point.sellPrice - tax;

                trades.push({
                    time: point.time, side: "sell", quantity: held,
                    price: point.sellPrice, tax: tax, cashAfter: cash,
                });

                held = 0;
                openCost = 0;
            }
        }

        return { trades: trades, cash: cash, openQuantity: held, openCost: openCost };
    }

    /**
     * Profit from simply buying at the first step with a buy price and
     * selling everything at the last step with a sell price, with the same
     * budget, quantity caps and tax as the strategy. The baseline a strategy
     * should beat.
     *
     * @param {SeriesPoint[]} series
     * @param {BacktestSettings} settings
     * @param {{limit?: number}} item
     * @param {function(number): number} geTax
     * @returns {number}  Profit in gp (negative for a loss). 0 when there is no buy step before a sell step.
     */
    function buyAndHoldProfit(series, settings, item, geTax) {
        checkInputs(series, settings, geTax);

        const buyIndex = series.findIndex(function (point) { return isPrice(point.buyPrice); });
        let sellIndex = -1;
        for (let index = series.length - 1; index > buyIndex; index--) {
            if (isPrice(series[index].sellPrice)) { sellIndex = index; break; }
        }
        if (buyIndex === -1 || sellIndex === -1) return 0;

        const buyPoint = series[buyIndex];
        const sellPoint = series[sellIndex];
        const buyLimit = createBuyLimit(item, Backtest.WINDOWS[settings.window].stepSeconds);
        const quantity = buyQuantity(buyPoint, settings.budget, buyLimit);

        return quantity * (sellPoint.sellPrice - geTax(sellPoint.sellPrice)) - quantity * buyPoint.buyPrice;
    }

    Backtest.simulate = simulate;
    Backtest.buyAndHoldProfit = buyAndHoldProfit;

    if (isNode) {
        module.exports = Backtest;
    }
})(typeof globalThis !== "undefined" ? globalThis : this);
