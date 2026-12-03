const API_BASE = "https://prices.runescape.wiki/api";
const ICON_BASE = "https://oldschool.runescape.wiki/images/";

const itemIcon = document.getElementById("item-icon");
const itemName = document.getElementById("item-name");
const itemReport = document.getElementById("item-report");
const pageParams = new URLSearchParams(window.location.search);

// the settings sent from the item page's Generate Report button
let reportData = null;
try {
    reportData = JSON.parse(sessionStorage.getItem("sentReport"));
}
catch (error) {
    console.error(error);
}

// the finished backtest, kept so save_report.js can save it
let currentResult = null;

function showError(message) {
    itemName.textContent = message;
    document.title = message;
}

async function fetchJson(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error("Request failed: " + url);
    }
    return response.json();
}

// fills in the item name and icon at the top of the page
async function loadItem(id) {
    try {
        const items = await fetchJson(API_BASE + "/v1/osrs/mapping");

        const item = items.find(item => item.id === Number(id));
        if (!item) {
            showError("Item not found");
            return;
        }

        itemName.textContent = item.name;
        document.title = item.name + " Report";

        if (item.icon) {
            itemIcon.src = ICON_BASE + encodeURIComponent(item.icon.replace(/ /g, "_"));
            itemIcon.alt = item.name;
            itemIcon.hidden = false;
        }
    }
    catch (error) {
        console.error(error);
        showError("Unable to load item");
    }
}

// runs the backtest with the settings from the item page and shows the report (report_out/)
async function runReport(id) {
    // opened without settings, e.g. from a bookmark or the homepage's Mini Reports
    if (!reportData || reportData.itemId !== Number(id)) {
        ReportOut.renderMessage(itemReport, "No report settings yet", [
            "Choose a budget, a time window and buy and sell conditions on the item page, then click Generate Report.",
        ], { href: "../individual_item/index.html?id=" + id, text: "Go to the item page" });
        return;
    }

    ReportOut.renderMessage(itemReport, "Running backtest...", ["Downloading price history. This can take a few seconds."]);

    try {
        currentResult = await Backtest.runBacktest(reportData);
        ReportOut.renderReport(currentResult, itemReport);
        // there's a report to save now
        document.getElementById("save-report-button").hidden = false;
    }
    catch (error) {
        console.error(error);
        // the engine's messages are written to be shown; bad settings list each problem
        ReportOut.renderMessage(itemReport, "Couldn't run the backtest",
            error.validationErrors || [error.message],
            { href: "../individual_item/index.html?id=" + id, text: "Back to the item page" });
    }
}

//only generate a new report when not viewing a saved one (?report= is handled in save_report.js)
if (!pageParams.has("report"))
{
    const id = pageParams.get("id");
    if (!id || !/^\d+$/.test(id)) {
        showError("No item selected");
        ReportOut.renderMessage(itemReport, "No item selected", ["Open a report from an item's page."]);
    }
    else {
        loadItem(id);
        runReport(id);
    }
}
