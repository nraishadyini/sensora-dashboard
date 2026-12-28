"use strict";

/* =========================================================
   WINDMON - UMT WIND OBSERVATORY
   1-minute sampling / 10-minute average upload dashboard
   ========================================================= */


/* =========================================================
   1. CONFIGURATION
   ========================================================= */

const CHANNEL_ID = "3621323";
const READ_API_KEY = "";

const REFRESH_INTERVAL = 10000;
const RECORD_LIMIT = 60;
const REQUEST_TIMEOUT = 15000;

const SAMPLING_INTERVAL_MINUTES = 1;
const SAMPLES_PER_UPLOAD = 10;
const UPLOAD_INTERVAL_MINUTES = 10;

const FIELDS = {
    temperature: "field1",
    humidity: "field2",
    pressure: "field3",
    south: "field4",
    west: "field5",
    north: "field6",
    east: "field7",
    wifiRSSI: "field8"
};


/* =========================================================
   2. GLOBAL VARIABLES
   ========================================================= */

let latestFeeds = [];
let batteryVoltageHistory = [];

let batteryDiodeOffset = 0.25;

let refreshTimer = null;
let isRefreshing = false;

// Station health is calculated from the same long ThingSpeak history
// used by the reference dashboard (up to 2100 uploads).
let stationHealth = null;
let stationHealthFetchedAt = 0;
const STATION_HEALTH_TTL = 60000;
const EXPECTED_UPLOAD_SECONDS = 600;
const MAX_UPLOAD_GAP_SECONDS = EXPECTED_UPLOAD_SECONDS * 3 + 90;


/* =========================================================
   3. GENERAL HELPER FUNCTIONS
   ========================================================= */

function el(id) {
    return document.getElementById(id);
}

function setText(id, value) {
    const element = el(id);

    if (element) {
        element.textContent = value;
    }
}

function validNumber(value) {
    return (
        value !== null &&
        value !== undefined &&
        value !== "" &&
        Number.isFinite(Number(value))
    );
}

function numberValue(value) {
    return validNumber(value) ? Number(value) : null;
}

function formatValue(value, decimals = 1) {
    return validNumber(value)
        ? Number(value).toFixed(decimals)
        : "--";
}

function getLocalTime(value) {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return "--";
    }

    return date.toLocaleString("en-MY", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    });
}

function getAgeMinutes(value) {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return null;
    }

    return Math.max(
        0,
        (Date.now() - date.getTime()) / 60000
    );
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function getFieldValues(feeds, field) {
    return feeds
        .map(feed => numberValue(feed[field]))
        .filter(value => value !== null);
}

function getStatistics(values) {
    if (!values.length) {
        return null;
    }

    const sum = values.reduce(
        (total, value) => total + value,
        0
    );

    return {
        min: Math.min(...values),
        max: Math.max(...values),
        avg: sum / values.length
    };
}

function formatDuration(milliseconds) {
    const totalSeconds = Math.floor(milliseconds / 1000);

    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);

    if (days > 0) {
        return `${days}d ${hours}h ${minutes}m`;
    }

    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }

    return `${minutes}m`;
}


/* =========================================================
   3A. STATION HEALTH (MATCH REFERENCE DASHBOARD)
   ========================================================= */

function computeStationHealth(rawFeeds) {
    const timestamps = (Array.isArray(rawFeeds) ? rawFeeds : [])
        .map(feed => feed?.created_at ? Date.parse(feed.created_at) : NaN)
        .filter(Number.isFinite)
        .sort((a, b) => a - b);

    if (!timestamps.length) {
        return {
            expectedIntervalSec: EXPECTED_UPLOAD_SECONDS,
            measuredIntervalSec: null,
            streakStartMs: null,
            lastUploadMs: null,
            streakCount: 0,
            deliveryPct: null
        };
    }

    let streakIndex = timestamps.length - 1;
    const gaps = [];
    for (let i = timestamps.length - 1; i > 0; i--) {
        const gapSec = (timestamps[i] - timestamps[i - 1]) / 1000;
        if (gapSec >= 0 && gapSec <= MAX_UPLOAD_GAP_SECONDS) {
            streakIndex = i - 1;
            if (gapSec >= 15) gaps.push(gapSec);
        } else {
            break;
        }
    }

    let measuredIntervalSec = null;
    if (gaps.length) {
        const recent = gaps.slice(0, 12).sort((a, b) => a - b);
        measuredIntervalSec = Math.round(recent[Math.floor(recent.length / 2)]);
    }

    const startMs = timestamps[streakIndex];
    const lastMs = timestamps[timestamps.length - 1];
    const streakCount = timestamps.length - streakIndex;
    const spanSec = Math.max(0, (lastMs - startMs) / 1000);
    const expectedCount = Math.max(1, Math.round(spanSec / EXPECTED_UPLOAD_SECONDS) + 1);

    return {
        expectedIntervalSec: EXPECTED_UPLOAD_SECONDS,
        measuredIntervalSec,
        streakStartMs: startMs,
        lastUploadMs: lastMs,
        streakCount,
        deliveryPct: Math.min(100, Math.round((streakCount / expectedCount) * 100))
    };
}

async function refreshStationHealth(recentFeeds) {
    const now = Date.now();
    if (stationHealth && now - stationHealthFetchedAt < STATION_HEALTH_TTL) {
        return;
    }

    try {
        const url = `https://api.thingspeak.com/channels/${CHANNEL_ID}/feeds.json?results=2100&status=true` +
            (READ_API_KEY.trim() ? `&api_key=${encodeURIComponent(READ_API_KEY)}` : "");
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(`ThingSpeak HTTP ${response.status}`);
        const data = await response.json();
        stationHealth = computeStationHealth(data.feeds);
        stationHealthFetchedAt = Date.now();
    } catch (error) {
        console.warn("Unable to refresh long-term station health; using recent records.", error);
        if (!stationHealth) stationHealth = computeStationHealth(recentFeeds);
        stationHealthFetchedAt = now;
    }
}

function formatDurationSeconds(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    const pad = n => String(n).padStart(2, "0");
    if (days) return `${days}d ${hours}h ${pad(minutes)}m`;
    if (hours) return `${hours}h ${pad(minutes)}m ${pad(secs)}s`;
    return `${minutes}m ${pad(secs)}s`;
}

function updateStationLiveTimer() {
    if (!latestFeeds.length) return;
    const latest = latestFeeds[latestFeeds.length - 1];
    const latestMs = new Date(latest.created_at).getTime();
    if (!Number.isFinite(latestMs)) return;

    const now = Date.now();
    const elapsed = Math.max(0, (now - latestMs) / 1000);
    const expected = stationHealth?.expectedIntervalSec || EXPECTED_UPLOAD_SECONDS;
    const remaining = expected - elapsed;
    const nextText = remaining > 0
        ? `Online · in 00:${String(Math.ceil(remaining)).padStart(2, "0")}`
        : elapsed <= expected + 90
            ? `Upload due (+${Math.round(elapsed - expected)}s)`
            : elapsed <= expected * 2 + 120
                ? `Delayed (+${formatDurationSeconds(elapsed - expected)})`
                : `Offline (${formatDurationSeconds(elapsed)} ago)`;
    setText("nextUpload", nextText);

    const progress = el("uploadProgress");
    if (progress) progress.style.width = `${Math.min(100, elapsed / expected * 100)}%`;

    const health = stationHealth || {};
    const streakStart = health.streakStartMs || latestMs;
    const offline = elapsed > expected * 3 + 90;
    const uptimeSeconds = offline
        ? Math.max(0, (latestMs - streakStart) / 1000)
        : Math.max(0, (now - streakStart) / 1000);
    setText("stationUptime", offline ? `Stopped (${formatDurationSeconds(uptimeSeconds)})` : formatDurationSeconds(uptimeSeconds));

    const uploads = health.streakCount || 1;
    const delivery = health.deliveryPct == null ? "" : `${health.deliveryPct}% delivery`;
    const avg = health.measuredIntervalSec ? ` · ~${formatDurationSeconds(health.measuredIntervalSec)} avg` : "";
    setText("uptimeDetails", `${uploads} uploads${delivery ? ` · ${delivery}` : ""}${avg}`);
}

/* =========================================================
   4. FETCH THINGSPEAK DATA
   ========================================================= */

async function fetchThingSpeakData() {

    let url =
        `https://api.thingspeak.com/channels/${CHANNEL_ID}/feeds.json` +
        `?results=${RECORD_LIMIT}&status=true`;

    if (READ_API_KEY.trim() !== "") {
        url += `&api_key=${encodeURIComponent(READ_API_KEY)}`;
    }

    const controller = new AbortController();

    const timeout = setTimeout(
        () => controller.abort(),
        REQUEST_TIMEOUT
    );

    try {

        const response = await fetch(url, {
            method: "GET",
            cache: "no-store",
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error(
                `ThingSpeak HTTP error: ${response.status}`
            );
        }

        const result = await response.json();

        if (!result || !Array.isArray(result.feeds)) {
            throw new Error("Invalid ThingSpeak response.");
        }

        return result.feeds.sort(
            (a, b) =>
                new Date(a.created_at) - new Date(b.created_at)
        );

    } finally {
        clearTimeout(timeout);
    }
}


/* =========================================================
   5. WIND DIRECTION DETECTION
   ========================================================= */

function detectWindDirection(data) {

    const sensors = [
        {
            label: "South",
            angle: 180,
            field: FIELDS.south
        },
        {
            label: "West",
            angle: 270,
            field: FIELDS.west
        },
        {
            label: "North",
            angle: 0,
            field: FIELDS.north
        },
        {
            label: "East",
            angle: 90,
            field: FIELDS.east
        }
    ];

    const active = sensors.filter(sensor => {

        const value = numberValue(data[sensor.field]);

        return value !== null && value > 0;
    });

    if (active.length === 0) {
        return null;
    }

    if (active.length > 1) {
        return {
            label: "Multiple Signals",
            angle: null,
            multiple: true
        };
    }

    return active[0];
}


/* =========================================================
   6. UPDATE WIND COMPASS
   ========================================================= */

function updateWindDisplay(direction) {

    const needle = el("needle");

    if (!direction) {

        setText("compassValue", "--°");
        setText("compassLabel", "NO WIND SIGNAL");

        setText(
            "windNote",
            "No active wind direction sensor detected."
        );

        if (needle) {
            needle.style.transform =
                "translate(-50%, -50%) rotate(-90deg)";

            needle.style.opacity = "0.3";
        }

        return;
    }

    if (direction.multiple) {

        setText("compassValue", "--°");
        setText("compassLabel", "MULTIPLE SIGNALS");

        setText(
            "windNote",
            "More than one direction sensor is active."
        );

        if (needle) {
            needle.style.opacity = "0.3";
        }

        return;
    }

    setText(
        "compassValue",
        `${direction.angle}°`
    );

        setText(
        "compassLabel",
        direction.label.toUpperCase()
    );

    setText(
        "windNote",
        `Detected wind direction: ${direction.label}`
    );

    if (needle) {

        needle.style.transform =
            `translate(-50%, -50%) rotate(${direction.angle - 90}deg)`;

        needle.style.opacity = "1";
    }
}


/* =========================================================
   7. UPDATE VANE SENSOR STATUS
   ========================================================= */

function updateVaneStatus(data) {

    const directions = [
        { field: FIELDS.north, id: "northState" },
        { field: FIELDS.east, id: "eastState" },
        { field: FIELDS.south, id: "southState" },
        { field: FIELDS.west, id: "westState" }
    ];

    directions.forEach(item => {

        const value = numberValue(data[item.field]);

        const active = value !== null && value > 0;

        setText(
            item.id,
            active ? "ACTIVE" : "OFF"
        );

        const parent = el(item.id)?.parentElement;

        if (parent) {
            parent.classList.toggle(
                "sensor-active",
                active
            );
        }
    });
}


/* =========================================================
   8. SPARKLINE CHARTS
   ========================================================= */

function createSparkline(values, color) {

    const valid = values.filter(
        value => Number.isFinite(value)
    );

    if (valid.length < 2) {
        return `<span class="chart-empty">Not enough data</span>`;
    }

    const width = 250;
    const height = 72;
    const padding = 5;

    const min = Math.min(...valid);
    const max = Math.max(...valid);
    const range = max - min || 1;

    const points = valid.map((value, index) => {

        const x = padding +
            (index / (valid.length - 1)) *
            (width - padding * 2);

        const y = height - padding -
            ((value - min) / range) *
            (height - padding * 2);

        return `${x},${y}`;
    });

    const pointString = points.join(" ");
    const lastPoint = points[points.length - 1].split(",");

    const gradientId =
        "gradient-" + color.replace("#", "");

    return `
        <svg viewBox="0 0 ${width} ${height}"
             class="sparkline-svg"
             role="img"
             aria-label="Ten-minute average sensor history">

            <defs>
                <linearGradient id="${gradientId}"
                                x1="0" y1="0" x2="0" y2="1">

                    <stop offset="0%"
                          stop-color="${color}"
                          stop-opacity=".18"/>

                    <stop offset="100%"
                          stop-color="${color}"
                          stop-opacity="0"/>
                </linearGradient>
            </defs>

            <polygon
                points="${padding},${height - padding} ${pointString} ${width - padding},${height - padding}"
                fill="url(#${gradientId})"
            />

            <polyline
                points="${pointString}"
                fill="none"
                stroke="${color}"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
            />

            <circle
                cx="${lastPoint[0]}"
                cy="${lastPoint[1]}"
                r="4"
                fill="${color}"
            />
        </svg>
    `;
}

function updateSparkline(id, feeds, field, color) {

    const chart = el(id);

    if (!chart) return;

    const values = feeds
        .map(feed => numberValue(feed[field]))
        .filter(value => value !== null);

    chart.innerHTML = createSparkline(values, color);
}


/* =========================================================
   9. SENSOR STATISTICS
   Based on ThingSpeak 10-minute average records
   ========================================================= */

function updateSensorStatistics(feeds) {

    const configurations = [
        {
            field: "field1",
            min: "tempMin",
            avg: "tempAvg",
            max: "tempMax",
            chart: "tempChart",
            color: "#c34b16"
        },
        {
            field: "field2",
            min: "humidityMin",
            avg: "humidityAvg",
            max: "humidityMax",
            chart: "humidityChart",
            color: "#078fc0"
        },
        {
            field: "field3",
            min: "pressureMin",
            avg: "pressureAvg",
            max: "pressureMax",
            chart: "pressureChart",
            color: "#176b98"
        }
    ];

    configurations.forEach(config => {

        const values = getFieldValues(
            feeds,
            config.field
        );

        const stats = getStatistics(values);

        if (!stats) return;

        setText(config.min, stats.min.toFixed(1));
        setText(config.avg, stats.avg.toFixed(1));
        setText(config.max, stats.max.toFixed(1));

        updateSparkline(
            config.chart,
            feeds,
            config.field,
            config.color
        );
    });
}


/* =========================================================
   10. DEW POINT
   ========================================================= */

function calculateDewPoint(temperature, humidity) {

    if (
        !Number.isFinite(temperature) ||
        !Number.isFinite(humidity) ||
        humidity <= 0
    ) {
        return null;
    }

    const a = 17.27;
    const b = 237.7;

    const alpha =
        (a * temperature) / (b + temperature) +
        Math.log(humidity / 100);

    return (b * alpha) / (a - alpha);
}


/* =========================================================
   11. FEELS-LIKE TEMPERATURE
   ========================================================= */

function calculateFeelsLike(temperature, humidity) {

    if (
        !Number.isFinite(temperature) ||
        !Number.isFinite(humidity)
    ) {
        return null;
    }

    const temperatureF =
        temperature * 9 / 5 + 32;

    if (temperature < 27 || humidity < 40) {
        return temperature;
    }

    const rh = humidity;
    const t = temperatureF;

    const heatIndexF =
        -42.379 +
        2.04901523 * t +
        10.14333127 * rh -
        0.22475541 * t * rh -
        0.00683783 * t * t -
        0.05481717 * rh * rh +
        0.00122874 * t * t * rh +
        0.00085282 * t * rh * rh -
        0.00000199 * t * t * rh * rh;

    return (heatIndexF - 32) * 5 / 9;
}


/* =========================================================
   12. SENSOR CHANGE BADGES
   ========================================================= */

function updateChangeBadge(id, current, previous, unit) {

    if (
        !Number.isFinite(current) ||
        !Number.isFinite(previous)
    ) {
        setText(id, "--");
        return;
    }

    const difference = current - previous;

    const arrow =
        difference > 0 ? "↑" :
        difference < 0 ? "↓" : "→";

    const sign = difference > 0 ? "+" : "";

    setText(
        id,
        `${arrow} ${sign}${difference.toFixed(1)}${unit}`
    );

    const badge = el(id);

    if (badge) {
        badge.classList.toggle(
            "change-up",
            difference > 0
        );

        badge.classList.toggle(
            "change-down",
            difference < 0
        );
    }
}

/* =========================================================
   13. ENVIRONMENTAL SENSOR DISPLAY
   ========================================================= */

function updateEnvironmentalMetrics(feeds) {

    const latest = feeds[feeds.length - 1];

    const previous = feeds.length > 1
        ? feeds[feeds.length - 2]
        : null;

    const temperature = numberValue(latest.field1);
    const humidity = numberValue(latest.field2);
    const pressure = numberValue(latest.field3);

    setText(
        "temperature",
        temperature === null
            ? "-- °C"
            : `${temperature.toFixed(1)} °C`
    );

    setText(
        "humidity",
        humidity === null
            ? "-- %"
            : `${humidity.toFixed(1)} %`
    );

    setText(
        "pressure",
        pressure === null
            ? "-- hPa"
            : `${pressure.toFixed(1)} hPa`
    );

    if (temperature !== null && humidity !== null) {

        const dewPoint = calculateDewPoint(
            temperature,
            humidity
        );

        const feelsLike = calculateFeelsLike(
            temperature,
            humidity
        );

        setText(
            "dewPoint",
            dewPoint === null
                ? "Dew point -- °C"
                : `Dew point ${dewPoint.toFixed(1)} °C`
        );

        setText(
            "feelsLike",
            feelsLike === null
                ? "Feels like -- °C"
                : `Feels like ${feelsLike.toFixed(1)} °C`
        );

        let condition = "Comfort";

        if (humidity < 30) {
            condition = "Dry";
        } else if (humidity < 60) {
            condition = "Comfort";
        } else if (humidity < 80) {
            condition = "Humid";
        } else {
            condition = "Wet";
        }

        setText(
            "humidityCondition",
            `Humidity condition: ${condition}`
        );

        setText(
            "humidityConditionDetail",
            condition
        );

        const marker = el("humidityMarker");

        if (marker) {
            marker.style.left =
                `${Math.min(100, Math.max(0, humidity))}%`;
        }
    }

    if (previous) {

        updateChangeBadge(
            "tempChange",
            temperature,
            numberValue(previous.field1),
            "°"
        );

        updateChangeBadge(
            "humidityChange",
            humidity,
            numberValue(previous.field2),
            "%"
        );

        updateChangeBadge(
            "pressureChange",
            pressure,
            numberValue(previous.field3),
            " hPa"
        );
    }

    updatePressureTrend(feeds);
}


/* =========================================================
   14. PRESSURE TREND
   ========================================================= */

function updatePressureTrend(feeds) {

    const validFeeds = feeds.filter(feed =>
        numberValue(feed.field3) !== null
    );

    if (validFeeds.length < 2) {

        setText(
            "pressureTrend",
            "Pressure tendency: --"
        );

        setText(
            "pressureTrendDetail",
            "--"
        );

        return;
    }

    const latest = validFeeds[validFeeds.length - 1];

    const latestTime =
        new Date(latest.created_at).getTime();

    const targetTime =
        latestTime - 3 * 60 * 60 * 1000;

    let baseline = null;

    for (const feed of validFeeds) {

        const time =
            new Date(feed.created_at).getTime();

        if (time <= targetTime) {
            baseline = feed;
        }
    }

    if (!baseline) {
        baseline = validFeeds[0];
    }

    const difference =
        Number(latest.field3) -
        Number(baseline.field3);

    let description;

    if (difference > 0.5) {

        description =
            `Rising (+${difference.toFixed(2)} hPa)`;

    } else if (difference < -0.5) {

        description =
            `Falling (${difference.toFixed(2)} hPa)`;

    } else {

        const sign = difference >= 0 ? "+" : "";

        description =
            `Stable (${sign}${difference.toFixed(2)} hPa)`;
    }

    setText("pressureTrend", description);
    setText("pressureTrendDetail", description);
}


/* =========================================================
   15. TEMPERATURE RANGE
   ========================================================= */

function updateTemperatureRange(feeds) {

    const values = getFieldValues(feeds, "field1");

    const stats = getStatistics(values);

    if (!stats) {
        setText("temperatureRange", "--");
        return;
    }

    setText(
        "temperatureRange",
        `${stats.min.toFixed(1)}–${stats.max.toFixed(1)} °C`
    );
}


/* =========================================================
   16. DEVICE CONNECTION STATUS
   ========================================================= */

function updateDeviceStatus(latest) {

    const age = getAgeMinutes(latest.created_at);

    let status = "OFFLINE";
    let color = "#c0392b";

    if (age !== null && age <= 15) {

        status = "ONLINE";
        color = "#138a63";

    } else if (age !== null && age <= 30) {

        status = "DELAYED";
        color = "#d18b20";
    }

    setText("deviceStatus", status);
    setText("stationStatus", status);

    const indicator = el("statusIndicator");

    if (indicator) {
        indicator.style.background = color;
    }

    const pill = el("status");

    if (pill) {
        pill.style.color = color;
        pill.style.background = color + "18";
    }
}


/* =========================================================
   17. LAST UPDATE INFORMATION
   ========================================================= */

function updateTimestamp(latest) {

    setText(
        "updated",
        getLocalTime(latest.created_at)
    );

    const age = getAgeMinutes(latest.created_at);

    if (age === null) {

        setText("lastAge", "--");

    } else if (age < 1) {

        setText("lastAge", "Updated just now");

    } else {

        setText(
            "lastAge",
            `${Math.floor(age)} minutes ago`
        );
    }

    setText(
        "entryMeta",
        `Entry #${latest.entry_id ?? "--"}`
    );
}


/* =========================================================
   18. WIFI SIGNAL
   ========================================================= */

function updateWiFi(feeds) {
    const latest = feeds[feeds.length - 1];
    const rssi = numberValue(latest.field8);
    if (rssi === null) {
        setText("wifiRSSI", "-- dBm");
        setText("wifiQuality", "Not reported");
        setText("wifiEntryDetails", "Wi-Fi RSSI unavailable");
        return;
    }

    let quality = "Weak";
    if (rssi >= -60) quality = "Strong";
    else if (rssi >= -72) quality = "Good";
    else if (rssi >= -82) quality = "Fair";

    setText("wifiRSSI", `${rssi.toFixed(0)} dBm (${quality})`);
    setText("wifiQuality", quality);
    setText("wifiEntryDetails", `Entry #${latest.entry_id ?? "--"} · ${feeds.length} pts loaded`);
}
/* =========================================================
   19. NEXT 10-MINUTE UPLOAD
   ========================================================= */

function updateUploadStatus(feeds) {
    if (!feeds || !feeds.length) return;
    const latest = feeds[feeds.length - 1];
    setText("uploadLast", `Last: ${getLocalTime(latest.created_at)}`);
    updateStationLiveTimer();
}


/* =========================================================
   20. OBSERVED REPORTING PERIOD
   ========================================================= */

function updateStationUptime(feeds) {
    if (!feeds || !feeds.length) return;
    updateStationLiveTimer();
}


/* =========================================================
   21. QNH REFERENCE
   ========================================================= */

function setupQNH() {

    const input = el("qnhReference");

    if (!input) return;

    try {

        const saved =
            localStorage.getItem("windmon-qnh");

        if (saved && validNumber(saved)) {
            input.value = saved;
        }

    } catch (error) {
        console.warn("Unable to load QNH reference.", error);
    }

    input.addEventListener("input", () => {

        try {
            localStorage.setItem(
                "windmon-qnh",
                input.value
            );
        } catch (error) {
            console.warn("Unable to save QNH reference.", error);
        }

        if (latestFeeds.length) {
            updateQNH(latestFeeds);
        }
    });
}

function updateQNH(feeds) {

    const latest = feeds[feeds.length - 1];

    const pressure = numberValue(latest.field3);

    const reference = numberValue(
        el("qnhReference")?.value
    );

    if (
        pressure === null ||
        reference === null
    ) {
        setText(
            "qnhDifference",
            "Reference pressure unavailable"
        );

        return;
    }

    const difference = pressure - reference;

    const sign = difference >= 0 ? "+" : "";

    setText(
        "qnhDifference",
        `Station pressure difference: ${sign}${difference.toFixed(2)} hPa`
    );
}


/* =========================================================
   22. DERIVED DIAGNOSTICS
   ========================================================= */

function updateDiagnostics(feeds) {

    const validTemperature =
        getFieldValues(feeds, "field1");

    const validHumidity =
        getFieldValues(feeds, "field2");

    const validPressure =
        getFieldValues(feeds, "field3");

    const validCount = Math.min(
        validTemperature.length,
        validHumidity.length,
        validPressure.length
    );

    const percentage = feeds.length
        ? (validCount / feeds.length) * 100
        : 0;

    setText(
        "diagnosticSamples",
        `${feeds.length} average records analysed`
    );

    setText(
        "dataQuality",
        `${percentage.toFixed(0)}% valid`
    );

    updateTemperatureRange(feeds);

    const activeCount = feeds.filter(feed =>
        detectWindDirection(feed) !== null
    ).length;

    const windPercentage = feeds.length
        ? (activeCount / feeds.length) * 100
        : 0;

    setText(
        "windPersistence",
        `${windPercentage.toFixed(0)}%`
    );

    const latest = feeds[feeds.length - 1];

    const firmware =
        parseFirmwareStatus(latest.status);

    setText(
        "networkIndex",
        firmware && firmware.networkIndex !== null
            ? `Network ${firmware.networkIndex}`
            : "--"
    );
}


/* =========================================================
   23. RECORD AND SAMPLE COUNTS
   ========================================================= */

function updateRecordCount(feeds) {

    const latest = feeds[feeds.length - 1];

    const averageRecords = feeds.length;

    /*
       Each ThingSpeak record represents one 10-minute
       average upload.

       The represented sample count is an expected count
       only if all 10 one-minute samples were collected
       for every upload.
    */

    const expectedSampleSlots =
        averageRecords * SAMPLES_PER_UPLOAD;

    setText(
        "recordsLoaded",
        averageRecords
    );

    setText(
        "entryCount",
        `Entry #${latest.entry_id ?? "--"} · ${averageRecords} pts loaded`
    );

    setText(
        "observationCount",
        `${averageRecords} average records`
    );
}


/* =========================================================
   24. RECENT OBSERVATIONS TABLE
   ========================================================= */

function updateObservations(feeds) {

    const tbody = el("observationsBody");

    if (!tbody) return;

    const newestFirst = [...feeds].reverse();

    tbody.innerHTML = newestFirst
        .slice(0, 20)
        .map((feed, index) => {

            const direction =
                detectWindDirection(feed);

            const heading = direction
                ? direction.multiple
                    ? "Multiple"
                    : `${direction.label} (${direction.angle}°)`
                : "No signal";

            return `
                <tr>
                    <td>${escapeHTML(feed.entry_id ?? index + 1)}</td>
                    <td>${escapeHTML(getLocalTime(feed.created_at))}</td>
                    <td>${formatValue(feed.field1, 2)}</td>
                    <td>${formatValue(feed.field2, 1)}</td>
                    <td>${formatValue(feed.field3, 2)}</td>
                    <td>${escapeHTML(heading)}</td>
                    <td>${formatValue(feed.field8, 0)}</td>
                </tr>
            `;

        })
        .join("");
}


/* =========================================================
   25. FIRMWARE STATUS PARSER
   ========================================================= */

/*
Firmware status format:

v<VOLTAGE>_w<WAKE_MS>_c<0-or-1>_s<NETWORK_INDEX>_n<SAMPLE_COUNT>

c = Cached IP used flag
s = Wi-Fi network index
n = Sample count reported by firmware
*/

function parseFirmwareStatus(status) {

    if (!status || typeof status !== "string") {
        return null;
    }

    const voltage =
        status.match(/(?:^|_)v(\d+(?:\.\d+)?)/);

    const wake =
        status.match(/(?:^|_)w(\d+)/);

    const cache =
        status.match(/(?:^|_)c([01])/);

    const network =
        status.match(/(?:^|_)s(\d+)/);

    const samples =
        status.match(/(?:^|_)n(\d+)/);

    return {

        voltage: voltage
            ? Number(voltage[1])
            : null,

        wake: wake
            ? Number(wake[1])
            : null,

        ipCached: cache
            ? cache[1] === "1"
            : null,

        networkIndex: network
            ? Number(network[1])
            : null,

        sampleCount: samples
            ? Number(samples[1])
            : null
    };
}


/* =========================================================
   26. BATTERY VOLTAGE AND SOC
   ========================================================= */

function calculateBatteryVoltage(rawVoltage) {

    if (!Number.isFinite(rawVoltage)) {
        return null;
    }

    return rawVoltage + batteryDiodeOffset;
}

function estimateBatterySOC(voltage) {

    if (!Number.isFinite(voltage)) {
        return null;
    }

    const curve = [
        [3.20, 0],
        [3.40, 5],
        [3.50, 10],
        [3.60, 20],
        [3.70, 35],
        [3.75, 50],
        [3.80, 65],
        [3.90, 80],
        [4.00, 90],
        [4.10, 95],
        [4.20, 100]
    ];

    if (voltage <= curve[0][0]) return 0;

    if (voltage >= curve[curve.length - 1][0]) {
        return 100;
    }

    for (let i = 0; i < curve.length - 1; i++) {

        const [v1, p1] = curve[i];
        const [v2, p2] = curve[i + 1];

        if (voltage >= v1 && voltage <= v2) {

            const ratio =
                (voltage - v1) / (v2 - v1);

            return p1 + ratio * (p2 - p1);
        }
    }

    return null;
}


/* =========================================================
   27. BATTERY DISCHARGE RATE
   ========================================================= */

function calculateDischargeRate(history) {

    if (
        !Array.isArray(history) ||
        history.length < 3
    ) {
        return null;
    }

    const startTime = history[0].time;

    const x = history.map(item =>
        (item.time - startTime) / 3600000
    );

    const y = history.map(item => item.voltage);

    const meanX =
        x.reduce((a, b) => a + b, 0) / x.length;

    const meanY =
        y.reduce((a, b) => a + b, 0) / y.length;

    let numerator = 0;
    let denominator = 0;

    for (let i = 0; i < x.length; i++) {

        numerator +=
            (x[i] - meanX) * (y[i] - meanY);

        denominator +=
            Math.pow(x[i] - meanX, 2);
    }

    if (denominator === 0) return null;

    return {

        slope: numerator / denominator,

        samples: history.length,

        spanHours: Math.max(...x)
    };
}

function estimateRuntime(voltage, dischargeRate) {

    if (
        !Number.isFinite(voltage) ||
        !Number.isFinite(dischargeRate) ||
        dischargeRate >= 0
    ) {
        return null;
    }

    return Math.max(
        0,
        (voltage - 3.20) / Math.abs(dischargeRate)
    );
}

function formatRuntime(hours) {

    if (!Number.isFinite(hours)) {
        return "--";
    }

    if (hours < 1) {
        return `${Math.round(hours * 60)} min`;
    }

    if (hours < 48) {
        return `${hours.toFixed(1)} hours`;
    }

    return `${(hours / 24).toFixed(1)} days`;
}


/* =========================================================
   28. BATTERY HISTORY
   ========================================================= */

function updateBatteryHistory(feeds) {

    batteryVoltageHistory = [];

    feeds.forEach(feed => {

        const firmware =
            parseFirmwareStatus(feed.status);

        if (
            firmware &&
            firmware.voltage !== null &&
            feed.created_at
        ) {

            const timestamp =
                new Date(feed.created_at).getTime();

            if (Number.isFinite(timestamp)) {

                batteryVoltageHistory.push({

                    time: timestamp,

                    voltage: calculateBatteryVoltage(
                        firmware.voltage
                    )
                });
            }
        }
    });

    batteryVoltageHistory.sort(
        (a, b) => a.time - b.time
    );

    updateBatteryDischarge();
}


/* =========================================================
   29. BATTERY DISCHARGE DISPLAY
   ========================================================= */

function updateBatteryDischarge() {

    const result =
        calculateDischargeRate(batteryVoltageHistory);

    const latest = batteryVoltageHistory[
        batteryVoltageHistory.length - 1
    ];

    if (!result || !latest) {

        setText("battRateVal", "--");

        setText(
            "battSpanSub",
            "Waiting for more voltage readings"
        );

        setText(
            "battConfTag",
            "INSUFFICIENT DATA"
        );

        setText("battEtaVal", "--");

        setText(
            "battEtaSub",
            "More voltage history required"
        );

        return;
    }

    const durationMinutes =
        result.spanHours * 60;

    setText(
        "battSpanSub",
        `${result.samples} samples · ${durationMinutes.toFixed(0)} minutes`
    );

    setText(
        "battRateVal",
        result.slope < 0
            ? `${Math.abs(result.slope).toFixed(4)} V/hour`
            : "No discharge detected"
    );

    if (
        result.samples < 3 ||
        durationMinutes < 30
    ) {

        setText(
            "battConfTag",
            "INSUFFICIENT DATA"
        );

        setText(
            "battEtaVal",
            "Not available"
        );

        setText(
            "battEtaSub",
            "At least 30 minutes of history required"
        );

        setText("battWeekTag", "ESTIMATE");

        return;
    }

    if (result.slope >= 0) {

        setText("battConfTag", "NO DISCHARGE");

        setText("battEtaVal", "Not available");

        setText(
            "battEtaSub",
            "Battery voltage is stable or increasing"
        );

        return;
    }

    const runtime = estimateRuntime(
        latest.voltage,
        result.slope
    );

    setText(
        "battConfTag",
        "ESTIMATED"
    );

    setText(
        "battEtaVal",
        formatRuntime(runtime)
    );

    setText(
        "battEtaSub",
        "Based on recent voltage trend; not a guaranteed battery runtime"
    );
}

/* =========================================================
   30. BATTERY TELEMETRY DISPLAY
   ========================================================= */

function updateBatteryTelemetry(feeds) {

    if (!feeds || feeds.length === 0) return;

    const latest = feeds[feeds.length - 1];

    const firmware =
        parseFirmwareStatus(latest.status);

    if (!firmware) {

        setText("battVsysVal", "--");
        setText("battCellSub", "Voltage unavailable");
        setText("battSocTag", "WAITING");

        setText("wakeVal", "--");
        setText("wakeSub", "Firmware status unavailable");
        setText("wakeTag", "WAITING");

        setText("ipCacheVal", "--");
        setText("ipCacheSub", "Firmware status unavailable");
        setText("ipCacheTag", "WAITING");

        setText("fwFlagVal", "Unavailable");
        setText("fwFlagSub", "No valid status payload");
        setText("fwFlagTag", "UNAVAILABLE");

        setText(
            "battStatusNote",
            "No valid firmware status found in latest ThingSpeak record."
        );

        updateBatteryHistory(feeds);

        return;
    }

    if (firmware.voltage !== null) {

        const voltage =
            calculateBatteryVoltage(firmware.voltage);

        const soc =
            estimateBatterySOC(voltage);

        setText(
            "battVsysVal",
            `${voltage.toFixed(2)} V`
        );

        setText(
            "battCellSub",
            `Estimated voltage: ${voltage.toFixed(2)} V`
        );

        setText(
            "battSocTag",
            soc === null
                ? "UNAVAILABLE"
                : `EST. ${Math.round(soc)}% SOC`
        );
    }

    setText(
        "wakeVal",
        firmware.wake === null
            ? "--"
            : `${firmware.wake} ms`
    );

    setText(
        "wakeSub",
        "Latest reported wake duration"
    );

    setText(
        "wakeTag",
        firmware.wake === null
            ? "WAITING"
            : "RECEIVED"
    );

    setText(
        "ipCacheVal",
        firmware.ipCached === null
            ? "--"
            : firmware.ipCached
                ? "YES"
                : "NO"
    );

    setText(
        "ipCacheSub",
        firmware.ipCached === true
            ? "Cached IP was used"
            : firmware.ipCached === false
                ? "Cached IP was not used"
                : "No cache information"
    );

    setText(
        "ipCacheTag",
        firmware.ipCached === null
            ? "WAITING"
            : "LATEST RECORD"
    );

    setText(
        "fwFlagVal",
        firmware.networkIndex === null
            ? "Available"
            : `Network ${firmware.networkIndex}`
    );

    setText(
        "fwFlagSub",
        `Samples: ${firmware.sampleCount ?? "--"}`
    );

    setText("fwFlagTag", "RECEIVED");

    setText(
        "battStatusNote",
        "Battery voltage, SOC and runtime are estimates. Diode correction is selectable."
    );

    updateBatteryHistory(feeds);
}


/* =========================================================
   31. DIODE CORRECTION BUTTONS
   ========================================================= */

function setupDiodeCorrection() {

    const buttons =
        document.querySelectorAll("[data-diode]");

    buttons.forEach(button => {

        button.addEventListener("click", () => {

            batteryDiodeOffset =
                Number(button.dataset.diode);

            buttons.forEach(item => {

                item.classList.remove("active");

                item.setAttribute(
                    "aria-pressed",
                    "false"
                );
            });

            button.classList.add("active");

            button.setAttribute(
                "aria-pressed",
                "true"
            );

            updateBatteryTelemetry(latestFeeds);
        });
    });
}


/* =========================================================
   32. EXPORT CSV
   ========================================================= */

function exportDashboardCSV() {

    if (!latestFeeds.length) {

        alert("No data available to export.");

        return;
    }

    const headers = [
        "Entry ID",
        "Date and Time",
        "Temperature 10-min Average",
        "Humidity 10-min Average",
        "Pressure 10-min Average",
        "Wind South",
        "Wind West",
        "Wind North",
        "Wind East",
        "WiFi RSSI",
        "Firmware Status"
    ];

    const rows = latestFeeds.map(feed => [

        feed.entry_id ?? "",
        feed.created_at ?? "",
        feed.field1 ?? "",
        feed.field2 ?? "",
        feed.field3 ?? "",
        feed.field4 ?? "",
        feed.field5 ?? "",
        feed.field6 ?? "",
        feed.field7 ?? "",
        feed.field8 ?? "",
        feed.status ?? ""

    ]);

    const csv = [headers, ...rows]
        .map(row =>
            row.map(value =>
                `"${String(value).replace(/"/g, '""')}"`
            ).join(",")
        )
        .join("\n");

    const blob = new Blob(
        ["\uFEFF" + csv],
        { type: "text/csv;charset=utf-8;" }
    );

    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");

    link.href = url;
    link.download = "WINDMON_10_Minute_Average_Data.csv";

    document.body.appendChild(link);

    link.click();

    document.body.removeChild(link);

    URL.revokeObjectURL(url);
}


/* =========================================================
   33. LIGHT AND DARK MODE
   ========================================================= */

function applyTheme(theme) {

    document.documentElement.setAttribute(
        "data-theme",
        theme
    );

    const button = el("themeToggle");

    if (button) {

        button.textContent =
            theme === "dark"
                ? "☀️ Light Mode"
                : "🌙 Dark Mode";

        button.setAttribute(
            "aria-label",
            theme === "dark"
                ? "Switch to light mode"
                : "Switch to dark mode"
        );

        button.setAttribute(
            "aria-pressed",
            theme === "dark"
                ? "true"
                : "false"
        );
    }
}

function setupThemeToggle() {

    const button = el("themeToggle");

    if (!button) {
        console.error("WINDMON: Theme button not found.");
        return;
    }

    let theme = "light";

    try {

        const saved =
            localStorage.getItem("windmon-theme");

        if (saved === "light" || saved === "dark") {
            theme = saved;
        }

    } catch (error) {
        console.warn("Unable to load theme preference.", error);
    }

    applyTheme(theme);

    button.addEventListener("click", () => {

        const current =
            document.documentElement.getAttribute("data-theme") ||
            "light";

        const next =
            current === "light"
                ? "dark"
                : "light";

        applyTheme(next);

        try {

            localStorage.setItem(
                "windmon-theme",
                next
            );

        } catch (error) {
            console.warn("Unable to save theme preference.", error);
        }
    });
}




/* =========================================================
   33A. SENSOR ANALYTICS CHARTS
   ========================================================= */

let windmonTrendCharts = {
    temperatureHumidity: null,
    pressure: null
};

function updateSensorTrendCharts(feeds) {
    if (!Array.isArray(feeds) || feeds.length === 0) return;

    const tempCanvas = el("temperatureHumidityChart");
    const pressureCanvas = el("pressureTrendChart");
    if (!tempCanvas || !pressureCanvas) {
        console.warn("Sensor Analytics canvases were not found in index.html.");
        return;
    }

    if (typeof window.Chart === "undefined") {
        console.error("Chart.js is unavailable. Check the Chart.js CDN connection.");
        return;
    }

    const rows = feeds.filter(feed => feed && feed.created_at);
    const labels = rows.map(feed => {
        const date = new Date(feed.created_at);
        return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("en-MY", {
            day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
        });
    });
    const values = field => rows.map(feed => numberValue(feed[field]));

    const commonOptions = {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
            legend: { display: true, position: "top", labels: { usePointStyle: true, boxWidth: 8 } },
            tooltip: { enabled: true }
        },
        elements: { line: { tension: 0.3, borderWidth: 2 }, point: { radius: 2, hoverRadius: 5 } },
        scales: {
            x: { grid: { display: false }, ticks: { maxTicksLimit: 7, maxRotation: 0 } },
            y: { beginAtZero: false, grid: { color: "rgba(120,140,160,0.14)" } }
        }
    };

    if (windmonTrendCharts.temperatureHumidity) {
        windmonTrendCharts.temperatureHumidity.destroy();
    }
    windmonTrendCharts.temperatureHumidity = new Chart(tempCanvas.getContext("2d"), {
        type: "line",
        data: {
            labels,
            datasets: [
                { label: "Temperature (°C)", data: values("field1"), borderColor: "#e59a32", backgroundColor: "rgba(229,154,50,0.10)", yAxisID: "y", spanGaps: true },
                { label: "Humidity (%)", data: values("field2"), borderColor: "#3298c8", backgroundColor: "rgba(50,152,200,0.10)", yAxisID: "y1", spanGaps: true }
            ]
        },
        options: {
            ...commonOptions,
            scales: {
                ...commonOptions.scales,
                y: { ...commonOptions.scales.y, position: "left", title: { display: true, text: "Temperature (°C)" } },
                y1: { position: "right", min: 0, max: 100, grid: { drawOnChartArea: false }, title: { display: true, text: "Humidity (%)" } }
            }
        }
    });

    if (windmonTrendCharts.pressure) {
        windmonTrendCharts.pressure.destroy();
    }
    windmonTrendCharts.pressure = new Chart(pressureCanvas.getContext("2d"), {
        type: "line",
        data: {
            labels,
            datasets: [
                { label: "Pressure (hPa)", data: values("field3"), borderColor: "#5578b8", backgroundColor: "rgba(85,120,184,0.12)", fill: true, spanGaps: true }
            ]
        },
        options: {
            ...commonOptions,
            plugins: { ...commonOptions.plugins, legend: { display: false } },
            scales: {
                ...commonOptions.scales,
                y: { ...commonOptions.scales.y, title: { display: true, text: "Pressure (hPa)" } }
            }
        }
    });
}


/* =========================================================
   34. UPDATE ALL DASHBOARD COMPONENTS
   ========================================================= */

function updateDashboardDisplay(feeds) {

    if (!feeds || feeds.length === 0) {
        return;
    }

    latestFeeds = feeds;

    const latest = feeds[feeds.length - 1];

    // Wind compass and vane
    updateWindDisplay(
        detectWindDirection(latest)
    );

    updateVaneStatus(latest);

    // Environmental sensor cards
    updateEnvironmentalMetrics(feeds);

    // Min, average, max and charts
    updateSensorStatistics(feeds);
    updateSensorTrendCharts(feeds);

    // Connection and timestamps
    updateDeviceStatus(latest);
    updateTimestamp(latest);

    // Wi-Fi and upload information
    updateWiFi(feeds);
    updateUploadStatus(feeds);

    // Reporting period
    updateStationUptime(feeds);

    // QNH and diagnostics
    updateQNH(feeds);
    updateDiagnostics(feeds);

    // Record count and observations
    updateRecordCount(feeds);
    updateObservations(feeds);

    // Battery and firmware
    updateBatteryTelemetry(feeds);
}


/* =========================================================
   35. REFRESH DASHBOARD
   ========================================================= */

async function refreshDashboard() {

    if (isRefreshing) return;

    isRefreshing = true;

    const refreshButton =
        el("refreshButton");

    if (refreshButton) {

        refreshButton.disabled = true;

        refreshButton.classList.add("loading");
    }

    try {

        const feeds =
            await fetchThingSpeakData();

        if (!feeds || feeds.length === 0) {

            throw new Error(
                "No sensor records found in ThingSpeak."
            );
        }

        await refreshStationHealth(feeds);
        updateDashboardDisplay(feeds);

        console.log(
            "WINDMON dashboard updated successfully.",
            {
                thingSpeakRecords: feeds.length,
                expectedSampleSlots:
                    feeds.length * SAMPLES_PER_UPLOAD,
                samplingIntervalMinutes:
                    SAMPLING_INTERVAL_MINUTES,
                uploadIntervalMinutes:
                    UPLOAD_INTERVAL_MINUTES
            }
        );

    } catch (error) {

        console.error(
            "WINDMON dashboard error:",
            error
        );

        setText(
            "updated",
            error.name === "AbortError"
                ? "Request timeout. Check connection."
                : error.message
        );

        setText(
            "deviceStatus",
            "CONNECTION ERROR"
        );

        setText(
            "stationStatus",
            "Connection Error"
        );

    } finally {

        if (refreshButton) {

            refreshButton.disabled = false;

            refreshButton.classList.remove("loading");
        }

        isRefreshing = false;
    }
}


/* =========================================================
   36. INITIALIZE DASHBOARD
   ========================================================= */

function setupDashboardButtons() {

    const refreshButton =
        el("refreshButton");

    const exportButton =
        el("exportCsv");

    if (refreshButton) {

        refreshButton.addEventListener(
            "click",
            refreshDashboard
        );
    }

    if (exportButton) {

        exportButton.addEventListener(
            "click",
            exportDashboardCSV
        );
    }

    setupDiodeCorrection();
    setupQNH();
}

function initDashboard() {

    console.log(
        "WINDMON Dashboard Initializing..."
    );

    setupThemeToggle();

    setupDashboardButtons();

    refreshDashboard();

    if (refreshTimer !== null) {
        clearInterval(refreshTimer);
    }

    refreshTimer = setInterval(
        refreshDashboard,
        REFRESH_INTERVAL
    );

    // Keep the upload countdown and station uptime ticking every second.
    setInterval(updateStationLiveTimer, 1000);

    console.log(
        "WINDMON Dashboard Initialized Successfully."
    );
}


/* =========================================================
   37. START WINDMON
   ========================================================= */

if (document.readyState === "loading") {

    document.addEventListener(
        "DOMContentLoaded",
        initDashboard
    );

} else {

    initDashboard();
}


/* =========================================================
   END OF WINDMON DASHBOARD
   ========================================================= */
