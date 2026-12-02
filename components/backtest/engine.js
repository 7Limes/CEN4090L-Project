/**
 * Backtest engine entry point (issues #113 and #107).
 *
 * Pages call ONE function to run a backtest:
 *
 *     const result = await Backtest.runBacktest(settings);
 *
 * settings and result are described in contract.js (BacktestSettings and
 * BacktestResult). runBacktest() runs the whole pipeline:
 *
 *     validate the settings
 *     -> look up the item (its GE buy limit) in the prices API's /mapping list
 *     -> download the price history          (history.js)
 *     -> evaluate the buy and sell conditions (conditions.js, inside simulate)
 *     -> simulate the trades                  (simulate.js)
 *     -> work out the summary                 (summarize, below)
 *
 * Load these files in this order, each with a plain <script> tag (no
 * type="module"), so the page keeps working when opened from disk:
 *
 *     <script src="../components/geTax.js"></script>
 *     <script src="../components/backtest/contract.js"></script>
 *     <script src="../components/backtest/conditions.js"></script>
 *     <script src="../components/backtest/history.js"></script>
 *     <script src="../components/backtest/simulate.js"></script>
 *     <script src="../components/backtest/engine.js"></script>
 *
 * The function name, its argument and the shape of what it returns are the
 * same as the stub from #113, so pages written against the stub keep
 * working. The only difference is that isSample is now false.
 */
(function (root) {
    "use strict";

    // In the browser, the files above have already filled in the global Backtest.
    // In Node (e.g. unit tests), load them with require() instead.
    const isNode = typeof module === "object" && module !== null && typeof module.exports === "object";
    const Backtest = isNode ? require("./simulate.js") : root.Backtest;
    if (isNode) require("./history.js");
    const geTax = isNode ? require("../geTax.js").geTax : root.geTax;

    if (!Backtest || typeof Backtest.validateSettings !== "function" || typeof Backtest.evaluateSeries !== "function"
        || typeof Backtest.loadHistory !== "function" || typeof Backtest.simulate !== "function") {
        throw new Error("engine.js: load contract.js, conditions.js, history.js and simulate.js (components/backtest/) before this file.");
    }
    if (typeof geTax !== "function") {
        throw new Error("engine.js: load components/geTax.js before this file.");
    }

    const MAPPING_URL = "https://prices.runescape.wiki/api/v1/osrs/mapping";

    // the item list is large and rarely changes, so it is downloaded once per page
    let mappingRequest = null;

    function isPrice(value) {
        return typeof value === "number" && Number.isFinite(value) && value > 0;
    }

    // the item's /mapping entry (name, buy limit, ...)
    async function lookUpItem(itemId) {
        if (!mappingRequest) {
            mappingRequest = (async function () {
                let response;
                try {
                    response = await fetch(MAPPING_URL);
                }
                catch (networkError) {
                    throw new Error("Couldn't download the item list. Check your internet connection and try again.");
                }
                if (!response.ok) {
                    throw new Error("The prices API couldn't send the item list right now (HTTP " + response.status + "). Try again in a minute.");
                }
                const items = await response.json();
                if (!Array.isArray(items)) {
                    throw new Error("The prices API sent the item list in an unexpected format.");
                }
                return items;
            })();
            // a failed download is tried again on the next backtest
            mappingRequest.catch(function () { mappingRequest = null; });
        }

        const items = await mappingRequest;
        const item = items.find(function (entry) { return entry && entry.id === itemId; });
        if (!item) {
            throw new Error("Item " + itemId + " isn't in the Grand Exchange item list.");
        }
        return item;
    }

    /**
     * Works out the summary numbers the report page shows.
     *
     * @param {Trade[]} trades  From Backtest.simulate().
     * @param {SeriesPoint[]} series  The price history the trades were simulated on.
     * @param {BacktestSettings} settings
     * @param {{cash: number, openQuantity: number}} endState  The rest of what Backtest.simulate() returned.
     * @param {{item: Object, geTax: function(number): number}} context
     *     The item's /mapping entry and the tax function, used for the
     *     buy-and-hold baseline and to value items still held.
     * @returns {BacktestSummary}
     */
    function summarize(trades, series, settings, endState, context) {
        const tax = context && typeof context.geTax === "function" ? context.geTax : geTax;
        const item = context ? context.item : undefined;
        const budget = settings.budget;

        // completed trades: each sale with the buy before it
        let completedTrades = 0;
        let winningTrades = 0;
        let totalTax = 0;
        let lastBuy = null;
        for (const trade of trades) {
            totalTax += trade.tax;
            if (trade.side === "buy") {
                lastBuy = trade;
            }
            else if (lastBuy) {
                completedTrades++;
                const proceeds = trade.quantity * trade.price - trade.tax;
                const cost = lastBuy.quantity * lastBuy.price;
                if (proceeds > cost) winningTrades++;
                lastBuy = null;
            }
        }

        // items still held are valued at the last instant-sell price, after tax
        let unrealizedValue = 0;
        const openQuantity = endState.openQuantity;
        if (openQuantity > 0) {
            for (let index = series.length - 1; index >= 0; index--) {
                const sellPrice = series[index].sellPrice;
                if (isPrice(sellPrice)) {
                    unrealizedValue = openQuantity * (sellPrice - tax(sellPrice));
                    break;
                }
            }
        }

        const endingValue = endState.cash + unrealizedValue;
        const netProfit = endingValue - budget;
        const buyAndHoldProfit = Backtest.buyAndHoldProfit(series, settings, item, tax);

        return {
            startingBudget: budget,
            endingValue: endingValue,
            netProfit: netProfit,
            returnPercent: netProfit / budget * 100,
            completedTrades: completedTrades,
            winningTrades: winningTrades,
            winRate: completedTrades === 0 ? 0 : winningTrades / completedTrades * 100,
            totalTax: totalTax,
            buyAndHoldProfit: buyAndHoldProfit,
            buyAndHoldReturnPercent: buyAndHoldProfit / budget * 100,
            openQuantity: openQuantity,
            unrealizedValue: unrealizedValue,
            noTrades: trades.length === 0,
        };
    }

    /**
     * Runs a backtest.
     *
     * Returns a Promise because it downloads the item list and price history
     * first. Use it with await, or with .then():
     *
     *     try {
     *         const result = await Backtest.runBacktest(settings);
     *     }
     *     catch (error) {
     *         // error.message is readable and can be shown to the user;
     *         // for bad settings, error.validationErrors lists each problem separately
     *     }
     *
     * A strategy that never trades is not an error: it resolves with
     * summary.noTrades set to true.
     *
     * @param {BacktestSettings} settings
     * @returns {Promise<BacktestResult>}
     *     Rejects with an Error when the settings don't pass Backtest.validateSettings(),
     *     the item doesn't exist, the download fails, or the item has too little history.
     */
    async function runBacktest(settings) {
        const validationErrors = Backtest.validateSettings(settings);
        if (validationErrors.length > 0) {
            const error = new Error("Invalid backtest settings. " + validationErrors.join(" "));
            error.validationErrors = validationErrors;
            throw error;
        }

        // an independent copy, so changing the settings later can't change a result
        const settingsCopy = JSON.parse(JSON.stringify(settings));

        const item = await lookUpItem(settingsCopy.itemId);
        const series = await Backtest.loadHistory(settingsCopy.itemId, settingsCopy.window, { itemName: item.name });
        const endState = Backtest.simulate(series, settingsCopy, item, geTax);
        const summary = summarize(endState.trades, series, settingsCopy, endState, { item: item, geTax: geTax });

        return {
            isSample: false,
            settings: settingsCopy,
            timestep: Backtest.WINDOWS[settingsCopy.window].timestep,
            series: series,
            trades: endState.trades,
            summary: summary,
        };
    }

    Backtest.summarize = summarize;
    Backtest.runBacktest = runBacktest;

    if (isNode) {
        module.exports = Backtest;
    }
})(typeof globalThis !== "undefined" ? globalThis : this);
