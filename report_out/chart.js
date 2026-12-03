/**
 * Report output: price chart with the strategy's trades marked on it.
 *
 *     ReportOut.drawChart(canvas, result);
 *
 * Draws result.series (instant-buy and instant-sell prices) as two lines,
 * with a green marker at every buy and a red marker at every sell. Uses
 * Chart.js, loaded from the CDN the item page already uses:
 *
 *     <script src="https://cdn.jsdelivr.net/npm/chart.js@4.6.1/dist/chart.umd.min.js"></script>
 *
 * If Chart.js didn't load (offline, CDN down), the canvas is swapped for a
 * short message and the rest of the report still shows.
 */
(function (root) {
    "use strict";

    const ReportOut = root.ReportOut = root.ReportOut || {};

    const FONT = { family: '"Runescape Chat Font Regular", sans-serif', size: 15 };
    const GRID_COLOR = "rgba(172, 169, 169, 0.42)";

    // same axis and legend look as the item page's price chart (individual_item/price_chart.js)
    function chartOptions() {
        const axis = {
            grid: { color: GRID_COLOR },
            ticks: { color: "white", font: FONT, maxTicksLimit: 8 },
        };

        return {
            animation: false,
            maintainAspectRatio: false,
            layout: { padding: { left: 15, right: 30, top: 5, bottom: 15 } },
            interaction: { mode: "index", intersect: false },
            scales: { x: axis, y: axis },
            plugins: {
                legend: { labels: { font: FONT, color: "white" } },
                tooltip: {
                    // leaves out the empty marker rows on steps without a trade
                    filter: function (item) { return item.raw !== null; },
                    callbacks: {
                        label: function (item) {
                            return item.dataset.label + ": " + ReportOut.formatGp(item.raw);
                        },
                    },
                },
            },
        };
    }

    // a price line across the whole window
    function priceLine(label, values, color) {
        return {
            label: label,
            data: values,
            borderColor: color,
            backgroundColor: color,
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 3,
            spanGaps: true,
        };
    }

    // trade markers only, no line between them
    function tradeMarkers(label, values, color, rotation) {
        return {
            label: label,
            data: values,
            showLine: false,
            pointStyle: "triangle",
            rotation: rotation,
            pointRadius: 7,
            pointHoverRadius: 9,
            borderColor: "black",
            borderWidth: 1,
            backgroundColor: color,
        };
    }

    function showChartMessage(canvas, message) {
        const text = document.createElement("p");
        text.className = "ro-chart-message";
        text.textContent = message;
        canvas.replaceWith(text);
    }

    /**
     * @param {HTMLCanvasElement} canvas  Already in the page, inside a box with a set height.
     * @param {BacktestResult} result
     */
    function drawChart(canvas, result) {
        if (typeof root.Chart !== "function") {
            showChartMessage(canvas, "The price chart couldn't load. The numbers above are still correct.");
            return;
        }

        const series = result.series;
        const labels = series.map(function (point) {
            return ReportOut.formatTime(point.time, result.timestep);
        });

        // each trade happens at the time of one series step; put its price on that step
        const stepByTime = new Map(series.map(function (point, index) { return [point.time, index]; }));
        const buys = series.map(function () { return null; });
        const sells = series.map(function () { return null; });

        result.trades.forEach(function (trade) {
            const index = stepByTime.get(trade.time);
            if (index === undefined) return;
            (trade.side === "buy" ? buys : sells)[index] = trade.price;
        });

        new root.Chart(canvas, {
            type: "line",
            data: {
                labels: labels,
                datasets: [
                    priceLine("Instant-buy price", series.map(function (point) { return point.buyPrice; }), "yellow"),
                    priceLine("Instant-sell price", series.map(function (point) { return point.sellPrice; }), "#c8b89a"),
                    tradeMarkers("Bought", buys, "#00FF00", 0),
                    tradeMarkers("Sold", sells, "#FF3030", 180),
                ],
            },
            options: chartOptions(),
        });
    }

    ReportOut.drawChart = drawChart;
})(typeof globalThis !== "undefined" ? globalThis : this);
