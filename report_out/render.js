/**
 * Report output: builds the HTML report from a backtest result.
 *
 *     ReportOut.renderReport(result, container);
 *     ReportOut.renderMessage(container, title, lines, link);
 *
 * result is a BacktestResult from Backtest.runBacktest()
 * (components/backtest/). renderReport replaces everything inside container
 * with the report: the period tested, the headline numbers, a comparison
 * with buy and hold, the strategy's conditions, a price chart with the
 * trades on it, and a table of every trade.
 *
 * It only reads the result, so the same function shows a fresh backtest and
 * a saved one (save_report.js stores the result, not the HTML).
 *
 * All text goes in with textContent, never innerHTML, so nothing in a result
 * can turn into markup.
 *
 * Needs format.js and chart.js from this folder, and report_out.css.
 */
(function (root) {
    "use strict";

    const ReportOut = root.ReportOut = root.ReportOut || {};

    // creates an element with an optional class and text
    function el(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    }

    // a section with a yellow heading, like the panels on the item page
    function section(title) {
        const box = el("section", "ro-section");
        box.append(el("h3", null, title));
        return box;
    }

    // green for gains, red for losses, yellow for zero
    function toneClass(value) {
        if (value > 0) return "ro-positive";
        if (value < 0) return "ro-negative";
        return "";
    }

    // one box in the stats row: big value on top, gray label under it
    function stat(value, label, tone) {
        const box = el("div", "ro-stat");
        box.append(el("p", "ro-stat-value " + (tone || ""), value), el("p", "ro-stat-label", label));
        return box;
    }

    // "Last month: Nov 2, 6 PM to Dec 2, 12 PM (6h steps)"
    function renderPeriod(result) {
        const series = result.series;
        let text = ReportOut.windowLabel(result.settings.window);

        if (series.length > 0) {
            const first = ReportOut.formatTime(series[0].time, result.timestep);
            const last = ReportOut.formatTime(series[series.length - 1].time, result.timestep);
            text += ": " + first + " to " + last;
        }

        return el("p", "ro-period", text + " (" + result.timestep + " steps)");
    }

    function renderSummary(summary) {
        const row = el("div", "ro-stats");
        row.append(
            stat(ReportOut.formatGpShort(summary.netProfit, true), "Net profit", toneClass(summary.netProfit)),
            stat(ReportOut.formatPercent(summary.returnPercent, true), "Return", toneClass(summary.returnPercent)),
            stat(ReportOut.formatPercent(summary.buyAndHoldReturnPercent, true), "Buy and hold", toneClass(summary.buyAndHoldReturnPercent)),
            stat(ReportOut.formatPercent(summary.winRate), "Win rate (" + summary.winningTrades + " of " + summary.completedTrades + ")"),
            stat(ReportOut.formatNumber(summary.completedTrades), "Completed trades"),
            stat(ReportOut.formatGpShort(summary.totalTax), "GE tax paid")
        );
        return row;
    }

    // one plain sentence on how the strategy did against buy and hold, plus any notes
    function renderVerdict(summary) {
        const box = el("div", "ro-verdict");

        const lead = summary.returnPercent - summary.buyAndHoldReturnPercent;
        const points = ReportOut.formatPercent(Math.abs(lead)).replace("%", " percentage points");
        let verdict;
        if (Math.round(lead * 100) === 0) {
            verdict = "The strategy did about the same as buying at the start and selling at the end.";
        }
        else if (lead > 0) {
            verdict = "The strategy beat buying and holding by " + points + ".";
        }
        else {
            verdict = "The strategy did worse than buying and holding, by " + points + ".";
        }
        box.append(el("p", null, verdict));

        box.append(el("p", null,
            "Started with " + ReportOut.formatGp(summary.startingBudget)
            + " and ended with " + ReportOut.formatGp(summary.endingValue) + "."));

        if (summary.noTrades) {
            box.append(el("p", "ro-note", "The buy conditions were never met in this window, so the strategy never traded."));
        }

        if (summary.openQuantity > 0) {
            box.append(el("p", "ro-note",
                "Still holding " + ReportOut.formatNumber(summary.openQuantity) + " items at the end, valued at "
                + ReportOut.formatGp(summary.unrealizedValue) + " after tax at the last sell price."));
        }

        return box;
    }

    // a buy or sell condition list as lines: "Price change < -1%", "AND Trade volume > 500"
    function renderConditionList(title, conditions) {
        const group = el("div", "ro-conditions");
        group.append(el("h4", null, title));

        const list = el("ul");
        conditions.forEach(function (condition, index) {
            const item = el("li");
            if (index > 0) {
                item.append(el("span", "ro-join", condition.join.toUpperCase() + " "));
            }
            item.append(document.createTextNode(ReportOut.describeCondition(condition)));
            list.append(item);
        });

        group.append(list);
        return group;
    }

    function renderStrategy(settings) {
        const box = section("Strategy");
        box.append(el("p", null,
            "Budget " + ReportOut.formatGp(settings.budget) + ", " + ReportOut.windowLabel(settings.window).toLowerCase() + "."));

        const groups = el("div", "ro-condition-groups");
        groups.append(
            renderConditionList("Buy when", settings.buy),
            renderConditionList("Sell when", settings.sell)
        );
        box.append(groups);

        // conditions are read top to bottom, so say so when a list mixes AND and OR
        const mixesJoins = [settings.buy, settings.sell].some(function (list) {
            const joins = new Set(list.slice(1).map(function (condition) { return condition.join; }));
            return joins.size > 1;
        });
        if (mixesJoins) {
            box.append(el("p", "ro-note", "Conditions combine top to bottom: A OR B AND C means (A OR B) AND C."));
        }

        return box;
    }

    function renderChartSection() {
        const box = section("Price and trades");
        const chartBox = el("div", "ro-chart");
        const canvas = el("canvas");
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", "Price history with buy and sell points");
        chartBox.append(canvas);
        box.append(chartBox);
        return { box: box, canvas: canvas };
    }

    // every trade, with the profit of each round trip on its sell row
    function renderTrades(result) {
        const box = section("Trades");

        const wrapper = el("div", "ro-table-wrapper");
        const table = el("table", "ro-trades");

        const head = el("thead");
        const headRow = el("tr");
        ["Date", "Action", "Quantity", "Price", "Tax", "Profit", "Cash after"].forEach(function (title, index) {
            // the number columns (Quantity onward) line up on the right
            headRow.append(el("th", index >= 2 ? "ro-number" : null, title));
        });
        head.append(headRow);

        const body = el("tbody");
        let lastBuy = null;
        result.trades.forEach(function (trade) {
            let profit = null;
            if (trade.side === "buy") {
                lastBuy = trade;
            }
            else if (lastBuy) {
                profit = trade.quantity * trade.price - trade.tax - lastBuy.quantity * lastBuy.price;
                lastBuy = null;
            }

            const row = el("tr");
            const isBuy = trade.side === "buy";
            row.append(
                el("td", null, ReportOut.formatTime(trade.time, result.timestep)),
                el("td", isBuy ? "ro-buy" : "ro-sell", isBuy ? "Buy" : "Sell"),
                el("td", "ro-number", ReportOut.formatNumber(trade.quantity)),
                el("td", "ro-number", ReportOut.formatGp(trade.price)),
                el("td", "ro-number", isBuy ? "-" : ReportOut.formatGp(trade.tax)),
                el("td", "ro-number " + (profit === null ? "" : toneClass(profit)), profit === null ? "-" : ReportOut.formatGp(profit, true)),
                el("td", "ro-number", ReportOut.formatGp(trade.cashAfter))
            );
            body.append(row);
        });

        table.append(head, body);
        wrapper.append(table);
        box.append(wrapper);
        return box;
    }

    /**
     * Shows a backtest result as the full report.
     * @param {BacktestResult} result
     * @param {HTMLElement} container  Its contents are replaced.
     */
    function renderReport(result, container) {
        const report = el("div", "ro-report");

        if (result.isSample) {
            report.append(el("p", "ro-notice", "Sample data: these numbers are made up and don't come from real prices."));
        }

        report.append(renderPeriod(result), renderSummary(result.summary), renderVerdict(result.summary));

        const chart = renderChartSection();
        report.append(chart.box);

        if (!result.summary.noTrades) {
            report.append(renderTrades(result));
        }

        report.append(renderStrategy(result.settings));

        container.replaceChildren(report);

        // Chart.js needs the canvas in the page to measure it
        ReportOut.drawChart(chart.canvas, result);
    }

    /**
     * Shows a short message in place of the report: loading, errors, or missing settings.
     * @param {HTMLElement} container  Its contents are replaced.
     * @param {string} title
     * @param {string[]} [lines]  Extra lines under the title, e.g. each validation error.
     * @param {{href: string, text: string}} [link]  Optional link under the lines.
     */
    function renderMessage(container, title, lines, link) {
        const box = el("div", "ro-report ro-message");
        box.append(el("h3", null, title));

        (lines || []).forEach(function (line) {
            box.append(el("p", null, line));
        });

        if (link) {
            const anchor = el("a", "ro-link", link.text);
            anchor.href = link.href;
            box.append(anchor);
        }

        container.replaceChildren(box);
    }

    ReportOut.renderReport = renderReport;
    ReportOut.renderMessage = renderMessage;
})(typeof globalThis !== "undefined" ? globalThis : this);
