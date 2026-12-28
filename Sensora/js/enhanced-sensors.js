
"use strict";

/* =====================================================
   SENSORA - ENHANCED SENSOR ANALYTICS
   Temperature | Humidity | Pressure
   Min | Average | Max | Trend | Sparkline
===================================================== */

(function () {

    const SENSOR_CONFIG = [
        {
            field: "field1",
            valueId: "temperature",
            minId: "tempMin",
            avgId: "tempAvg",
            maxId: "tempMax",
            changeId: "temperatureChange",
            chartId: "temperatureSparkline",
            decimals: 2,
            unit: "°C"
        },
        {
            field: "field2",
            valueId: "humidity",
            minId: "humidityMin",
            avgId: "humidityAvg",
            maxId: "humidityMax",
            changeId: "humidityChange",
            chartId: "humiditySparkline",
            decimals: 1,
            unit: "%"
        },
        {
            field: "field3",
            valueId: "pressure",
            minId: "pressureMin",
            avgId: "pressureAvg",
            maxId: "pressureMax",
            changeId: "pressureChange",
            chartId: "pressureSparkline",
            decimals: 2,
            unit: " hPa"
        }
    ];

    function element(id) {
        return document.getElementById(id);
    }

    function setText(id, value) {
        const el = element(id);
        if (el) el.textContent = value;
    }

    function validNumber(value) {
        return value !== null &&
            value !== undefined &&
            value !== "" &&
            Number.isFinite(Number(value));
    }

    function getValues(feeds, field) {
        return feeds
            .map(feed => Number(feed[field]))
            .filter(value => Number.isFinite(value));
    }

    function calculateAverage(values) {
        if (!values.length) return null;

        return values.reduce(
            (total, value) => total + value,
            0
        ) / values.length;
    }

    function updateChange(id, difference, decimals, unit) {
        const el = element(id);
        if (!el) return;

        let arrow = "→";
        let state = "neutral";

        if (difference > 0) {
            arrow = "↑";
            state = "positive";
        } else if (difference < 0) {
            arrow = "↓";
            state = "negative";
        }

        const sign = difference > 0 ? "+" : "";

        el.textContent =
            `${arrow} ${sign}${difference.toFixed(decimals)}${unit}`;

        el.className = `change-pill ${state}`;
    }

    function updateStatistics(config, feeds) {

        const values = getValues(feeds, config.field);

        if (!values.length) return;

        const current = values[values.length - 1];
        const previous = values.length > 1
            ? values[values.length - 2]
            : current;

        const minimum = Math.min(...values);
        const maximum = Math.max(...values);
        const average = calculateAverage(values);

        const valueElement = element(config.valueId);

        if (valueElement) {
            valueElement.innerHTML =
                `${current.toFixed(config.decimals)}<small>${config.unit.trim()}</small>`;
        }

        setText(
            config.minId,
            minimum.toFixed(config.decimals)
        );

        setText(
            config.avgId,
            average.toFixed(config.decimals)
        );

        setText(
            config.maxId,
            maximum.toFixed(config.decimals)
        );

        updateChange(
            config.changeId,
            current - previous,
            config.decimals,
            config.unit
        );

        drawSparkline(
            config.chartId,
            values.slice(-40)
        );
    }

    /* Draw SVG historical line chart */

    function drawSparkline(id, values) {

        const svg = element(id);

        if (!svg || !values.length) return;

        const line = svg.querySelector(".spark-line");
        const area = svg.querySelector(".spark-area");
        const point = svg.querySelector(".spark-point");

        if (!line || !area || !point) return;

        const width = 260;
        const height = 90;
        const padding = 8;

        const min = Math.min(...values);
        const max = Math.max(...values);
        const range = max - min || 1;

        const coordinates = values.map((value, index) => {

            const x = values.length === 1
                ? width / 2
                : padding +
                  index / (values.length - 1) *
                  (width - padding * 2);

            const y =
                height - padding -
                ((value - min) / range) *
                (height - padding * 2);

            return { x, y };
        });

        const path = coordinates
            .map((p, index) =>
                `${index === 0 ? "M" : "L"} ${p.x} ${p.y}`
            )
            .join(" ");

        const first = coordinates[0];
        const last = coordinates[coordinates.length - 1];

        line.setAttribute("d", path);

        area.setAttribute(
            "d",
            `${path} L ${last.x} ${height} L ${first.x} ${height} Z`
        );

        point.setAttribute("cx", last.x);
        point.setAttribute("cy", last.y);
    }

    /* Calculate dew point using Magnus formula */

    function calculateDewPoint(temperature, humidity) {

        if (
            !Number.isFinite(temperature) ||
            !Number.isFinite(humidity) ||
            humidity <= 0 ||
            humidity > 100
        ) {
            return null;
        }

        const a = 17.27;
        const b = 237.7;

        const gamma =
            (a * temperature / (b + temperature)) +
            Math.log(humidity / 100);

        return (b * gamma) / (a - gamma);
    }

    /* Update humidity information */

    function updateHumidity(feeds) {

        const latest = feeds[feeds.length - 1];

        const temperature = Number(latest.field1);
        const humidity = Number(latest.field2);

        const dewPoint = calculateDewPoint(
            temperature,
            humidity
        );

        if (dewPoint !== null) {
            setText(
                "dewPointText",
                `Dew point ${dewPoint.toFixed(1)} °C`
            );
        } else {
            setText(
                "dewPointText",
                "Dew point unavailable"
            );
        }

        const marker = element("humidityMarker");

        if (
            marker &&
            Number.isFinite(humidity) &&
            humidity >= 0 &&
            humidity <= 100
        ) {
            marker.style.left = `${humidity}%`;
        }

        let condition = "Comfortable";

        if (humidity < 30) {
            condition = "Dry";
        } else if (humidity < 60) {
            condition = "Comfortable";
        } else if (humidity < 80) {
            condition = "Humid";
        } else {
            condition = "Very humid";
        }

        setText("humidityCondition", condition);
    }

    /* Update pressure trend */

    function updatePressureTrend(feeds) {

        const values = getValues(feeds, "field3");

        if (values.length < 2) {
            setText(
                "pressureDescription",
                "Insufficient pressure history"
            );
            return;
        }

        const first = values[0];
        const last = values[values.length - 1];
        const difference = last - first;

        let trend = "Stable";

        if (difference > 0.5) {
            trend = "Rising";
        } else if (difference < -0.5) {
            trend = "Falling";
        }

        const sign = difference > 0 ? "+" : "";

        setText(
            "pressureDescription",
            `${trend} (${sign}${difference.toFixed(2)} hPa)`
        );
    }

    /* Main function called by dashboard.js */

    window.updateEnhancedSensorCards = function (feeds) {

        if (!Array.isArray(feeds) || feeds.length === 0) {
            console.warn(
                "SENSORA: No records available for sensor analytics."
            );
            return;
        }

        const sortedFeeds = [...feeds].sort(
            (a, b) =>
                new Date(a.created_at) - new Date(b.created_at)
        );

        SENSOR_CONFIG.forEach(config => {
            updateStatistics(config, sortedFeeds);
        });

        updateHumidity(sortedFeeds);
        updatePressureTrend(sortedFeeds);

        setText(
            "metricsSampleInfo",
            `Statistics calculated from ${sortedFeeds.length} available ThingSpeak records.`
        );

        console.log(
            "SENSORA enhanced sensor analytics updated."
        );
    };

})();
