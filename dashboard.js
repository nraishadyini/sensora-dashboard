"use strict";

/* =========================================================
   1. CONFIGURATION
   ========================================================= */

const CHANNEL_ID = "3621323";
const READ_API_KEY = "";

const REFRESH_INTERVAL = 10000;
const RECORD_LIMIT = 100;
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

    setText(
        "sidebarStatusText",
        status === "ONLINE" ? "Station online" :
        status === "DELAYED" ? "Update delayed" :
        "Station offline"
    );

    const sidebarIndicator = el("sidebarStatusIndicator");

    if (sidebarIndicator) {
        sidebarIndicator.style.background = color;
        sidebarIndicator.style.boxShadow = `0 0 12px ${color}`;
    }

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
        setText("wifiQuality", "--");

        return;
    }

    let quality = "Weak";

    if (rssi >= -55) {
        quality = "Strong";
    } else if (rssi >= -67) {
        quality = "Good";
    } else if (rssi >= -75) {
        quality = "Fair";
    }

    setText(
        "wifiRSSI",
        `${rssi.toFixed(0)} dBm`
    );

    setText(
        "wifiQuality",
        quality
    );
}


/* =========================================================
   19. NEXT 10-MINUTE UPLOAD
   ========================================================= */

function updateUploadStatus(feeds) {

    if (!feeds || feeds.length === 0) return;

    const latest = feeds[feeds.length - 1];

    const latestTime =
        new Date(latest.created_at).getTime();

    if (!Number.isFinite(latestTime)) return;

    const elapsedMinutes = Math.max(
        0,
        (Date.now() - latestTime) / 60000
    );

    const remainingMinutes = Math.max(
        0,
        UPLOAD_INTERVAL_MINUTES - elapsedMinutes
    );

    const progress = Math.min(
        100,
        (elapsedMinutes / UPLOAD_INTERVAL_MINUTES) * 100
    );

    let status;

    if (elapsedMinutes > UPLOAD_INTERVAL_MINUTES * 1.5) {

        const delay = Math.floor(
            elapsedMinutes - UPLOAD_INTERVAL_MINUTES
        );

        status = `Delayed (+${delay}m)`;

    } else if (remainingMinutes <= 1) {

        status = "Upload expected soon";

    } else {

        status =
            `Next upload in ${Math.ceil(remainingMinutes)} min`;
    }

    setText("nextUpload", status);

    setText(
        "uploadLast",
        `Last average uploaded: ${getLocalTime(latest.created_at)}`
    );

    const progressElement = el("uploadProgress");

    if (progressElement) {
        progressElement.style.width = `${progress}%`;
    }
}


/* =========================================================
   20. OBSERVED REPORTING PERIOD
   ========================================================= */

function updateStationUptime(feeds) {

    if (!feeds || feeds.length === 0) return;

    const firstTime =
        new Date(feeds[0].created_at).getTime();

    const lastTime =
        new Date(feeds[feeds.length - 1].created_at).getTime();

    if (
        !Number.isFinite(firstTime) ||
        !Number.isFinite(lastTime) ||
        lastTime < firstTime
    ) {
        return;
    }

    const observedDuration =
        lastTime - firstTime;

    setText(
        "stationUptime",
        formatDuration(observedDuration)
    );

    setText(
        "uptimeDetails",
        `${feeds.length} average records · 10-minute reporting span`
    );
}


/* =========================================================
   21. QNH REFERENCE
   ========================================================= */

function setupQNH() {

    const input = el("qnhReference");

    if (!input) return;

    try {

        const saved =
            localStorage.getItem("sensora-qnh");

        if (saved && validNumber(saved)) {
            input.value = saved;
        }

    } catch (error) {
        console.warn("Unable to load QNH reference.", error);
    }

    input.addEventListener("input", () => {

        try {
            localStorage.setItem(
                "sensora-qnh",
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

    // Calculate Network Index directly from the latest Wi-Fi RSSI.
    // RSSI range used for this dashboard: -100 dBm (0) to -50 dBm (100).
    // Example: -63 dBm = 74.
    const latest = feeds[feeds.length - 1];
    const rssi = numberValue(latest.field8);

    if (rssi === null) {
        setText("networkIndex", "--");
    } else {
        const networkIndex = Math.round(
            Math.max(0, Math.min(100, ((rssi + 100) / 50) * 100))
        );

        setText("networkIndex", `Network ${networkIndex}`);
    }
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
        `Entry #${latest.entry_id ?? "--"} · ≈${expectedSampleSlots} sample slots`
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
        [3.20, 0], [3.35, 3], [3.45, 7], [3.55, 14],
        [3.65, 25], [3.72, 38], [3.78, 50], [3.84, 62],
        [3.90, 72], [3.98, 82], [4.06, 90], [4.13, 96],
        [4.20, 100]
    ];

    if (voltage <= curve[0][0]) return 0;
    if (voltage >= curve[curve.length - 1][0]) return 100;

    for (let i = 1; i < curve.length; i++) {

        if (voltage <= curve[i][0]) {

            const [v0, s0] = curve[i - 1];
            const [v1, s1] = curve[i];

            return Math.round(
                s0 + ((voltage - v0) / (v1 - v0)) * (s1 - s0)
            );
        }
    }

    return 100;
}


/* =========================================================
   27. BATTERY DISCHARGE RATE
   ========================================================= */

function calculateDischargeRate(history) {

    if (!Array.isArray(history) || history.length < 4) {
        return null;
    }

    const startTime = history[0].time;

    const x = history.map(item =>
        (item.time - startTime) / 86400000
    );

    const y = history.map(item => item.voltage);

    const meanX =
        x.reduce((a, b) => a + b, 0) / x.length;

    const meanY =
        y.reduce((a, b) => a + b, 0) / y.length;

    let numerator = 0;
    let denominator = 0;

    for (let i = 0; i < x.length; i++) {
        numerator += (x[i] - meanX) * (y[i] - meanY);
        denominator += Math.pow(x[i] - meanX, 2);
    }

    if (denominator === 0) return null;

    return {
        slope: numerator / denominator,
        samples: history.length,
        spanDays: Math.max(...x),
        spanHours: Math.max(...x) * 24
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

    // dischargeRate is volts per day; project to the 3.20V nominal cutoff.
    return Math.max(0, (voltage - 3.20) / Math.abs(dischargeRate) * 24);
}

function formatRuntime(hours) {

    if (!Number.isFinite(hours)) return "--";

    if (hours < 1) return `${Math.round(hours * 60)} min`;
    if (hours < 48) return `${hours.toFixed(1)} hours`;

    return `${(hours / 24).toFixed(1)} days`;
}


/* =========================================================
   28. BATTERY HISTORY
   ========================================================= */

function updateBatteryHistory(feeds) {

    batteryVoltageHistory = [];

    feeds.forEach(feed => {

        const firmware = parseFirmwareStatus(feed.status);

        if (
            firmware &&
            firmware.voltage !== null &&
            firmware.voltage > 0 &&
            firmware.voltage < 4.4 &&
            feed.created_at
        ) {

            const timestamp = new Date(feed.created_at).getTime();

            if (Number.isFinite(timestamp)) {
                batteryVoltageHistory.push({
                    time: timestamp,
                    voltage: calculateBatteryVoltage(firmware.voltage)
                });
            }
        }
    });

    batteryVoltageHistory.sort((a, b) => a.time - b.time);

    // Friend's dashboard defaults to the latest 60 observations.
    batteryVoltageHistory = batteryVoltageHistory.slice(-60);

    updateBatteryDischarge();
}


/* =========================================================
   29. BATTERY DISCHARGE DISPLAY
   ========================================================= */

function updateBatteryDischarge() {

    const result = calculateDischargeRate(batteryVoltageHistory);
    const latest = batteryVoltageHistory[batteryVoltageHistory.length - 1];

    if (!result || !latest || result.samples < 4 || result.spanHours < 1) {

        setText("battRateVal", "--");
        setText(
            "battSpanSub",
            result
                ? `Need ≥1 h battery span (${result.spanHours.toFixed(1)} h)`
                : "Need at least 4 valid battery readings"
        );
        setText("battConfTag", "SHORT SPAN");
        setText("battEtaVal", "--");
        setText(
            "battEtaSub",
            "Requires at least 4 readings across 1 hour"
        );
        setText("battWeekTag", "PENDING");
        return;
    }

    const rateMvDay = result.slope * 1000;
    const cellVoltage = latest.voltage;
    const daysBrownout = rateMvDay < -2
        ? Math.max(0, (cellVoltage - 3.35) / (-result.slope))
        : null;
    const daysNominal = rateMvDay < -2
        ? Math.max(0, (cellVoltage - 3.20) / (-result.slope))
        : null;

    setText(
        "battRateVal",
        `${rateMvDay >= 0 ? "+" : ""}${rateMvDay.toFixed(0)} mV/day`
    );

    setText(
        "battSpanSub",
        `OLS across ${result.spanHours.toFixed(1)} h (${result.samples} samples)`
    );

    const confidence = result.spanHours >= 48
        ? "HIGH CONF."
        : result.spanHours >= 24
            ? "MODERATE"
            : "LOW (<24H)";

    setText("battConfTag", confidence);

    if (rateMvDay < -2) {

        const conservativeHours = daysBrownout * 24;

        setText("battEtaVal", `~${formatRuntime(conservativeHours)}`);
        setText(
            "battEtaSub",
            `3.35 V brownout · ~${daysNominal.toFixed(1)}d to 3.20 V nominal`
        );

        if (daysBrownout >= 7) {
            setText("battWeekTag", "≥ 7 DAYS LIKELY");
        } else if (daysNominal >= 7) {
            setText("battWeekTag", "BORDERLINE 7D");
        } else {
            setText("battWeekTag", "< 7 DAYS");
        }

    } else if (rateMvDay > 5) {

        setText("battEtaVal", "Charging / USB");
        setText("battEtaSub", "Voltage trending upward");
        setText("battWeekTag", "RISING");

    } else {

        setText("battEtaVal", "Flat plateau");
        setText("battEtaSub", "Too flat for linear ETA — check SoC %");
        setText("battWeekTag", "STABLE");
    }
}


/* =========================================================
   30. BATTERY TELEMETRY DISPLAY
   ========================================================= */

function updateBatteryTelemetry(feeds) {

    if (!feeds || feeds.length === 0) return;

    const latest = feeds[feeds.length - 1];
    const firmware = parseFirmwareStatus(latest.status);

    if (!firmware) {

        setText("battVsysVal", "--");
        setText("battCellSub", "No VSYS status telemetry");
        setText("battSocTag", "N/A");

        setText("wakeVal", "--");
        setText("wakeSub", "No wake timing reported");
        setText("wakeTag", "N/A");

        setText("ipCacheVal", "--");
        setText("ipCacheSub", "No IP cache telemetry");
        setText("ipCacheTag", "N/A");

        setText("fwFlagVal", "Unavailable");
        setText("fwFlagSub", "No valid status payload");
        setText("fwFlagTag", "UNAVAILABLE");

        setText(
            "battStatusNote",
            "Firmware status could not be read from the latest ThingSpeak record."
        );

        updateBatteryHistory(feeds);
        return;
    }

    if (firmware.voltage !== null) {

        const rawVoltage = firmware.voltage;
        const correctedVoltage = calculateBatteryVoltage(rawVoltage);
        const soc = estimateBatterySOC(correctedVoltage);

        // Keep VSYS raw in the main value; show corrected cell voltage below.
        setText("battVsysVal", `${rawVoltage.toFixed(2)} V`);
        setText(
            "battCellSub",
            `Est. cell ~${correctedVoltage.toFixed(2)} V (${batteryDiodeOffset > 0 ? "+0.25 V diode" : "direct VSYS"})`
        );
        setText(
            "battSocTag",
            soc === null ? "UNAVAILABLE" : `~${Math.round(soc)}% SOC`
        );

    } else {

        setText("battVsysVal", "--");
        setText("battCellSub", "Voltage unavailable");
        setText("battSocTag", "WAITING");
    }

    // Wake duration: latest value plus average across available observations.
    const wakeReadings = feeds
        .map(feed => {
            const parsed = parseFirmwareStatus(feed.status);
            return parsed && parsed.wake !== null ? parsed.wake : null;
        })
        .filter(value => value !== null);

    if (wakeReadings.length) {

        const latestWakeSeconds = firmware.wake !== null
            ? firmware.wake / 1000
            : wakeReadings[wakeReadings.length - 1] / 1000;

        const averageWakeSeconds =
            wakeReadings.reduce((sum, value) => sum + value, 0) /
            wakeReadings.length / 1000;

        setText("wakeVal", `${latestWakeSeconds.toFixed(2)} s`);
        setText(
            "wakeSub",
            `Avg ${averageWakeSeconds.toFixed(2)} s (${wakeReadings.length} wakes)`
        );
        setText(
            "wakeTag",
            averageWakeSeconds <= 8
                ? "FAST"
                : averageWakeSeconds <= 12
                    ? "NORMAL"
                    : "SLOW"
        );

    } else {

        setText("wakeVal", "--");
        setText("wakeSub", "No wake timing reported");
        setText("wakeTag", "N/A");
    }

    // Static IP cache hit rate across available firmware records.
    const cacheReadings = feeds
        .map(feed => {
            const parsed = parseFirmwareStatus(feed.status);
            return parsed && parsed.ipCached !== null
                ? parsed.ipCached
                : null;
        })
        .filter(value => value !== null);

    if (cacheReadings.length) {

        const hits = cacheReadings.filter(Boolean).length;
        const percentage = Math.round((hits / cacheReadings.length) * 100);

        setText("ipCacheVal", `${percentage}%`);
        setText(
            "ipCacheSub",
            `${hits}/${cacheReadings.length} wakes used static IP`
        );
        setText(
            "ipCacheTag",
            percentage >= 80 ? "HEALTHY" : "DHCP CHURN"
        );

    } else {

        setText("ipCacheVal", "--");
        setText("ipCacheSub", "No IP cache telemetry");
        setText("ipCacheTag", "N/A");
    }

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
        "VSYS is shown raw; estimated cell voltage and SOC use the selected diode correction. Runtime is an estimate."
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
    link.download = "SENSORA_10_Minute_Average_Data.csv";

    document.body.appendChild(link);

    link.click();

    document.body.removeChild(link);

    URL.revokeObjectURL(url);
}


/* =========================================================
   33. TEMPERATURE, HUMIDITY & PRESSURE TREND CHARTS
   ========================================================= */

let trendChartInstances = {
    temperatureHumidity: null,
    pressure: null
};

let chartLibraryPromise = null;


/* Load Chart.js */

function ensureChartLibrary() {

    if (window.Chart) {
        return Promise.resolve();
    }

    if (chartLibraryPromise) {
        return chartLibraryPromise;
    }

    chartLibraryPromise = new Promise((resolve, reject) => {

        const script = document.createElement("script");

        script.src =
            "https://cdn.jsdelivr.net/npm/chart.js";

        script.onload = resolve;

        script.onerror = () => {
            reject(new Error("Unable to load Chart.js"));
        };

        document.head.appendChild(script);

    });

    return chartLibraryPromise;
}


/* Create chart section */

function createTrendChartsSection() {

    if (document.getElementById("windTrendCharts")) {
        return;
    }

    const section = document.createElement("section");

    section.id = "windTrendCharts";

    section.innerHTML = `

        <div class="trend-heading">
            <div>
                <h2>Sensor Analytics</h2>
                <p>Historical environmental sensor readings</p>
            </div>

            <span class="trend-live">LIVE DATA</span>
        </div>

        <div class="trend-grid">

            <div class="trend-card">

                <h3>Temperature and Humidity Trend</h3>

                <p>
                    Temperature (°C) and Humidity (%)
                </p>

                <div class="trend-canvas">
                    <canvas id="temperatureHumidityChart"></canvas>
                </div>

            </div>

            <div class="trend-card">

                <h3>Barometric Pressure Trend</h3>

                <p>
                    Atmospheric pressure (hPa)
                </p>

                <div class="trend-canvas">
                    <canvas id="pressureTrendChart"></canvas>
                </div>

            </div>

        </div>
    `;

    const style = document.createElement("style");

    style.textContent = `

        #windTrendCharts {
            width: 100%;
            margin: 28px 0;
        }

        .trend-heading {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            margin-bottom: 18px;
        }

        .trend-heading h2 {
            margin: 0 0 5px;
        }

        .trend-heading p,
        .trend-card p {
            color: var(--muted, #8293a5);
            font-size: 13px;
            margin: 5px 0 15px;
        }

        .trend-live {
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 1px;
            color: #16a6a0;
        }

        .trend-grid {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 18px;
        }

        .trend-card {
            min-width: 0;
            padding: 20px;
            border-radius: 16px;
            background: var(--card, #ffffff);
            border: 1px solid var(--line, #e1e7ed);
            box-shadow: var(--shadow, 0 5px 20px rgba(0,0,0,.04));
        }

        .trend-card h3 {
            margin: 0;
            font-size: 16px;
        }

        .trend-canvas {
            position: relative;
            width: 100%;
            height: 280px;
        }

        @media (max-width: 850px) {
            .trend-grid {
                grid-template-columns: 1fr;
            }
        }

        @media (max-width: 500px) {
            .trend-card {
                padding: 14px;
            }

            .trend-canvas {
                height: 230px;
            }
        }

    `;

    document.head.appendChild(style);

    const main = document.querySelector("main");

    if (main) {
        main.appendChild(section);
    } else {
        document.body.appendChild(section);
    }
}


/* Update both trend charts */


async function updateTrendCharts(feeds) {

    if (!feeds || feeds.length === 0) return;

    createTrendChartsSection();

    try {
        await ensureChartLibrary();

        // Keep records even when one sensor field is null
        const records = feeds.filter(feed =>
            feed.created_at &&
            !Number.isNaN(new Date(feed.created_at).getTime())
        );

        if (records.length === 0) {
            console.warn("No valid timestamp records.");
            return;
        }

        const labels = records.map(feed =>
            new Date(feed.created_at).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit"
            })
        );

        // Process each sensor independently
        const temperature = records.map(feed =>
            numberValue(feed.field1)
        );

        const humidity = records.map(feed =>
            numberValue(feed.field2)
        );

        const pressure = records.map(feed =>
            numberValue(feed.field3)
        );

        // Temperature and Humidity Chart
        const temperatureCanvas =
            document.getElementById("temperatureHumidityChart");

        if (temperatureCanvas) {

            if (trendChartInstances.temperatureHumidity) {
                trendChartInstances.temperatureHumidity.destroy();
            }

            trendChartInstances.temperatureHumidity =
                new Chart(temperatureCanvas, {
                    type: "line",

                    data: {
                        labels: labels,
                        datasets: [
                            {
                                label: "Temperature (°C)",
                                data: temperature,
                                borderColor: "#e58b52",
                                backgroundColor: "rgba(229,139,82,0.12)",
                                borderWidth: 2,
                                tension: 0.35,
                                pointRadius: 2,
                                spanGaps: true,
                                yAxisID: "y"
                            },
                            {
                                label: "Humidity (%)",
                                data: humidity,
                                borderColor: "#55a9d6",
                                backgroundColor: "rgba(85,169,214,0.12)",
                                borderWidth: 2,
                                tension: 0.35,
                                pointRadius: 2,
                                spanGaps: true,
                                yAxisID: "y1"
                            }
                        ]
                    },

                    options: {
                        responsive: true,
                        maintainAspectRatio: false,

                        interaction: {
                            mode: "index",
                            intersect: false
                        },

                        plugins: {
                            legend: {
                                position: "top"
                            }
                        },

                        scales: {
                            x: {
                                ticks: {
                                    maxTicksLimit: 8
                                }
                            },

                            y: {
                                title: {
                                    display: true,
                                    text: "Temperature (°C)"
                                }
                            },

                            y1: {
                                position: "right",
                                min: 0,
                                max: 100,
                                grid: {
                                    drawOnChartArea: false
                                },
                                title: {
                                    display: true,
                                    text: "Humidity (%)"
                                }
                            }
                        }
                    }
                });
        }

        // Pressure Chart
        const pressureCanvas =
            document.getElementById("pressureTrendChart");

        if (pressureCanvas) {

            if (trendChartInstances.pressure) {
                trendChartInstances.pressure.destroy();
            }

            trendChartInstances.pressure =
                new Chart(pressureCanvas, {
                    type: "line",

                    data: {
                        labels: labels,
                        datasets: [
                            {
                                label: "Pressure (hPa)",
                                data: pressure,
                                borderColor: "#5da99a",
                                backgroundColor: "rgba(93,169,154,0.13)",
                                borderWidth: 2,
                                tension: 0.35,
                                pointRadius: 2,
                                spanGaps: true,
                                fill: true
                            },
                            {
                                label: "Reference (1013.25 hPa)",
                                data: labels.map(() => 1013.25),
                                borderColor: "#a5a5a5",
                                borderWidth: 1,
                                borderDash: [6, 5],
                                pointRadius: 0,
                                fill: false
                            }
                        ]
                    },

                    options: {
                        responsive: true,
                        maintainAspectRatio: false,

                        interaction: {
                            mode: "index",
                            intersect: false
                        },

                        plugins: {
                            legend: {
                                position: "top"
                            }
                        },

                        scales: {
                            x: {
                                ticks: {
                                    maxTicksLimit: 8
                                }
                            },

                            y: {
                                title: {
                                    display: true,
                                    text: "Pressure (hPa)"
                                }
                            }
                        }
                    }
                });
        }

        console.log("Trend charts updated.", {
            records: records.length,
            temperature,
            humidity,
            pressure
        });

    } catch (error) {
        console.error("Trend chart error:", error);
    }
}


/* =========================================================
   34. THEME, SIDEBAR NAVIGATION & HEADER CONTROLS
   ========================================================= */

const THEME_STORAGE_KEY = "sensora-theme";

function applyDashboardTheme(theme) {

    const selectedTheme = theme === "light" ? "light" : "dark";

    document.documentElement.setAttribute("data-theme", selectedTheme);
    document.body.setAttribute("data-theme", selectedTheme);

    const toggle = el("themeToggle");

    if (toggle) {
        toggle.innerHTML = selectedTheme === "dark"
            ? '☀ <span>Light Mode</span>'
            : '☾ <span>Dark Mode</span>';

        toggle.setAttribute(
            "aria-label",
            selectedTheme === "dark"
                ? "Switch to light mode"
                : "Switch to dark mode"
        );

        toggle.setAttribute("aria-pressed", String(selectedTheme === "dark"));
    }

    // Keep Chart.js text and grid colours readable in both themes.
    if (window.Chart) {
        const chartText = selectedTheme === "dark" ? "#b8c8dc" : "#64748b";
        const chartGrid = selectedTheme === "dark"
            ? "rgba(148, 170, 195, 0.16)"
            : "rgba(100, 116, 139, 0.16)";

        Chart.defaults.color = chartText;
        Chart.defaults.borderColor = chartGrid;

        Object.values(trendChartInstances).forEach(chart => {
            if (chart) {
                chart.options.color = chartText;
                chart.options.scales = chart.options.scales || {};

                Object.values(chart.options.scales).forEach(scale => {
                    scale.ticks = scale.ticks || {};
                    scale.ticks.color = chartText;
                    scale.grid = scale.grid || {};
                    scale.grid.color = chartGrid;
                    if (scale.title) {
                        scale.title.color = chartText;
                    }
                });

                if (chart.options.plugins && chart.options.plugins.legend) {
                    chart.options.plugins.legend.labels =
                        chart.options.plugins.legend.labels || {};
                    chart.options.plugins.legend.labels.color = chartText;
                }

                chart.update("none");
            }
        });
    }
}

function setupThemeToggle() {

    let savedTheme = "dark";

    try {
        const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);

        if (storedTheme === "light" || storedTheme === "dark") {
            savedTheme = storedTheme;
        }
    } catch (error) {
        console.warn("Unable to read saved theme preference.", error);
    }

    applyDashboardTheme(savedTheme);

    const toggle = el("themeToggle");

    if (!toggle) return;

    toggle.addEventListener("click", () => {

        const currentTheme =
            document.documentElement.getAttribute("data-theme") || "dark";

        const nextTheme = currentTheme === "dark" ? "light" : "dark";

        applyDashboardTheme(nextTheme);

        try {
            localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
        } catch (error) {
            console.warn("Unable to save theme preference.", error);
        }
    });
}

function setupSidebarNavigation() {

    const links = document.querySelectorAll(".sidebar-nav .nav-link");

    links.forEach(link => {

        link.addEventListener("click", event => {

            const targetSelector = link.getAttribute("href");

            if (!targetSelector || !targetSelector.startsWith("#")) return;

            const target = document.querySelector(targetSelector);

            if (!target) return;

            event.preventDefault();

            target.scrollIntoView({
                behavior: "smooth",
                block: "start"
            });

            links.forEach(item => item.classList.remove("active"));
            link.classList.add("active");
        });
    });
}

function setupHeaderControls() {

    const refreshButton = el("refreshButton");

    if (refreshButton) {
        refreshButton.addEventListener("click", () => {
            refreshDashboard();
        });
    }

    const exportButton = el("exportCsv");

    if (exportButton) {
        exportButton.addEventListener("click", exportDashboardCSV);
    }
}


/* =========================================================
   34. DASHBOARD INITIALIZATION & AUTO REFRESH
   ========================================================= */

async function refreshDashboard() {

    if (isRefreshing) return;

    isRefreshing = true;

    try {

        // Get latest records from ThingSpeak
        const feeds = await fetchThingSpeakData();

        if (!feeds || feeds.length === 0) {
            throw new Error("No ThingSpeak records available.");
        }

        // Save records globally
        latestFeeds = feeds;

        // Get latest sensor record
        const latest = feeds[feeds.length - 1];

        // Update existing dashboard components
        const direction = detectWindDirection(latest);

        updateWindDisplay(direction);
        updateVaneStatus(latest);

        updateSensorStatistics(feeds);
        updateEnvironmentalMetrics(feeds);

        updateDeviceStatus(latest);
        updateTimestamp(latest);

        updateWiFi(feeds);
        updateUploadStatus(feeds);
        updateStationUptime(feeds);

        updateQNH(feeds);
        updateDiagnostics(feeds);
        updateRecordCount(feeds);
        updateObservations(feeds);

        updateBatteryTelemetry(feeds);

        // Update the two new trend charts
        await updateTrendCharts(feeds);

        console.log("Dashboard updated successfully.");

    } catch (error) {

        console.error(
            "Dashboard refresh error:",
            error
        );

    } finally {

        isRefreshing = false;

    }
}


/* =========================================================
   35. INITIALIZE SENSORA DASHBOARD
   ========================================================= */

function initializeDashboard() {

    // Initialize dashboard settings and redesigned interface
    setupThemeToggle();
    setupSidebarNavigation();
    setupHeaderControls();

    setupQNH();
    setupDiodeCorrection();

    // Load data immediately
    refreshDashboard();

    // Refresh every 10 seconds
    if (refreshTimer !== null) {
        clearInterval(refreshTimer);
    }

    refreshTimer = setInterval(
        refreshDashboard,
        REFRESH_INTERVAL
    );

}


/* Start dashboard after page loads */

if (document.readyState === "loading") {

    document.addEventListener(
        "DOMContentLoaded",
        initializeDashboard
    );

} else {

    initializeDashboard();

}

/* =========================================================
   36. END OF SENSORA DASHBOARD
   ========================================================= */

console.log("SENSORA Dashboard JavaScript Loaded");

/* =========================================================
   35. END OF SENSORA DASHBOARD
   ========================================================= */

console.log("SENSORA Dashboard JavaScript Loaded");
