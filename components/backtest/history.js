/**
 * Backtest price history (part of issue #107).
 *
 * Downloads an item's price history from the OSRS Wiki prices API and turns
 * it into the series array described in contract.js (SeriesPoint[], oldest
 * step first). This is the only part of the engine that uses the network.
 *
 *     const series = await Backtest.loadHistory(itemId, window);
 *
 * Endpoint: /api/v1/osrs/timeseries?id=<itemId>&timestep=<1h|6h|24h>
 * Each request returns up to 365 points of the chosen step length, which
 * covers every window in Backtest.WINDOWS (at most 365 steps). The v2
 * endpoint the item page chart uses (?lookback=7d) only has hourly points for
 * 7 days, so it can't cover the longer windows.
 *
 * The series always has exactly Backtest.WINDOWS[window].steps points, one
 * per step, ending at the last finished step. The API leaves out steps where
 * nothing was traded; those steps are filled in with null prices and a
 * volume of 0, the same way the API reports a step where only one side
 * traded. Steps that line up in time is what lets the price_change metric in
 * conditions.js find the step exactly 24 hours earlier.
 *
 * Load order:
 *
 *     <script src="../components/backtest/contract.js"></script>
 *     <script src="../components/backtest/history.js"></script>
 *
 * Like contract.js, it is a classic script that can also be loaded in Node
 * with require(), so it can be unit tested without a browser.
 */
(function (root) {
    "use strict";

    // In the browser, contract.js has already created the global Backtest.
    // In Node (e.g. unit tests), load the contract with require() instead.
    const isNode = typeof module === "object" && module !== null && typeof module.exports === "object";
    const Backtest = isNode ? require("./contract.js") : root.Backtest;

    if (!Backtest || !Backtest.WINDOWS) {
        throw new Error("history.js: load components/backtest/contract.js before this file.");
    }

    const TIMESERIES_URL = "https://prices.runescape.wiki/api/v1/osrs/timeseries";

    // a series needs at least this many steps where the item traded (a buy or a sell price)
    const MIN_STEPS_WITH_PRICES = 2;

    function isPrice(value) {
        return typeof value === "number" && Number.isFinite(value) && value > 0;
    }

    function isCount(value) {
        return typeof value === "number" && Number.isFinite(value) && value > 0;
    }

    // one API entry as a SeriesPoint, at the given grid time
    function toSeriesPoint(time, entry) {
        if (!entry) {
            return { time: time, buyPrice: null, sellPrice: null, volume: 0 };
        }

        return {
            time: time,
            buyPrice: isPrice(entry.avgHighPrice) ? entry.avgHighPrice : null,
            sellPrice: isPrice(entry.avgLowPrice) ? entry.avgLowPrice : null,
            volume: (isCount(entry.highPriceVolume) ? entry.highPriceVolume : 0)
                + (isCount(entry.lowPriceVolume) ? entry.lowPriceVolume : 0),
        };
    }

    /**
     * Turns the API's data array into a full series for a window.
     * Kept separate from the download so it can be tested with made-up data.
     *
     * @param {Object[]} entries  The API's data array (timestamp, avgHighPrice, ...).
     * @param {string} windowKey  A key of Backtest.WINDOWS.
     * @param {number} nowSeconds  The current time, in Unix seconds.
     * @param {string} [itemLabel]  How errors name the item, e.g. "Abyssal whip".
     * @returns {SeriesPoint[]}  Exactly WINDOWS[windowKey].steps points, oldest first.
     * @throws {Error} When the item has no history or too little to backtest.
     */
    function buildSeries(entries, windowKey, nowSeconds, itemLabel) {
        const { label, stepSeconds, steps } = Backtest.WINDOWS[windowKey];
        const name = itemLabel || "This item";

        if (!Array.isArray(entries) || entries.length === 0) {
            throw new Error(name + " has no price history.");
        }

        // API entries by the start of their step
        const entriesByTime = new Map();
        let latestTime = -Infinity;
        for (const entry of entries) {
            if (!entry || typeof entry.timestamp !== "number") continue;
            const time = Math.floor(entry.timestamp / stepSeconds) * stepSeconds;
            entriesByTime.set(time, entry);
            latestTime = Math.max(latestTime, time);
        }

        // ends at the last finished step, or at the API's newest step if the
        // computer's clock is behind the API
        const lastFinishedStep = Math.floor(nowSeconds / stepSeconds) * stepSeconds - stepSeconds;
        const endTime = Math.max(lastFinishedStep, latestTime);

        const series = [];
        for (let index = 0; index < steps; index++) {
            const time = endTime - (steps - 1 - index) * stepSeconds;
            series.push(toSeriesPoint(time, entriesByTime.get(time)));
        }

        const stepsWithPrices = series.filter(function (point) {
            return point.buyPrice !== null || point.sellPrice !== null;
        }).length;

        if (stepsWithPrices < MIN_STEPS_WITH_PRICES) {
            throw new Error(name + " was traded in only " + stepsWithPrices + " of the " + steps
                + " steps in the " + label.toLowerCase() + ", which isn't enough to backtest."
                + " Try a longer time window or a more popular item.");
        }

        return series;
    }

    /**
     * Downloads an item's price history for a time window.
     *
     * @param {number} itemId  OSRS item id.
     * @param {"7d"|"1m"|"6m"|"1y"} windowKey
     * @param {Object} [options]
     * @param {string} [options.itemName]  Used in error messages instead of "Item <id>".
     * @param {Function} [options.fetch]   Replacement for fetch(), for tests.
     * @param {number} [options.now]       Current time in Unix seconds, for tests.
     * @returns {Promise<SeriesPoint[]>}  Oldest step first, WINDOWS[windowKey].steps points long.
     * @throws {Error} With a readable message when the download fails or there isn't enough history.
     */
    async function loadHistory(itemId, windowKey, options) {
        const settings = options || {};
        const fetchFn = settings.fetch || (typeof fetch === "function" ? fetch : null);
        const nowSeconds = typeof settings.now === "number" ? settings.now : Math.floor(Date.now() / 1000);
        const itemLabel = settings.itemName || "Item " + itemId;

        if (!Number.isInteger(itemId) || itemId <= 0) {
            throw new Error("loadHistory: itemId must be a whole number above 0.");
        }
        if (!Object.prototype.hasOwnProperty.call(Backtest.WINDOWS, windowKey)) {
            throw new Error("loadHistory: window must be one of " + Object.keys(Backtest.WINDOWS).join(", ") + ".");
        }
        if (!fetchFn) {
            throw new Error("loadHistory: fetch() is not available here.");
        }

        const url = TIMESERIES_URL + "?id=" + itemId + "&timestep=" + Backtest.WINDOWS[windowKey].timestep;

        let response;
        try {
            response = await fetchFn(url);
        }
        catch (networkError) {
            throw new Error("Couldn't download price history. Check your internet connection and try again.");
        }

        if (!response.ok) {
            throw new Error("The prices API couldn't send price history right now (HTTP " + response.status + "). Try again in a minute.");
        }

        let body;
        try {
            body = await response.json();
        }
        catch (parseError) {
            throw new Error("The prices API sent price history that couldn't be read.");
        }

        if (!body || !Array.isArray(body.data)) {
            throw new Error("The prices API sent price history in an unexpected format.");
        }

        return buildSeries(body.data, windowKey, nowSeconds, itemLabel);
    }

    Backtest.loadHistory = loadHistory;
    Backtest.buildSeries = buildSeries;

    if (isNode) {
        module.exports = Backtest;
    }
})(typeof globalThis !== "undefined" ? globalThis : this);
