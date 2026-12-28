
/* ============================================
   SENSORA - LIVE BUBBLE DASHBOARD
   Reads values from existing dashboard.js
============================================ */

document.addEventListener("DOMContentLoaded", function () {

    // Prevent duplicate bubble sections
    if (document.getElementById("sensoraBubbles")) return;

    const overview = document.querySelector(".overview-grid");

    if (!overview) {
        console.error("SENSORA overview section not found.");
        return;
    }

    // Create bubble dashboard
    const section = document.createElement("section");

    section.id = "sensoraBubbles";
    section.className = "sensora-bubble-grid";

    section.innerHTML = `
        <article class="bubble-card bubble-green">
            <div class="bubble-icon">🌡</div>
            <div class="bubble-info">
                <span>Air Temperature</span>
                <strong id="bubbleTemperature">--°C</strong>
                <small>Ambient temperature</small>
            </div>
        </article>

        <article class="bubble-card bubble-blue">
            <div class="bubble-icon">💧</div>
            <div class="bubble-info">
                <span>Relative Humidity</span>
                <strong id="bubbleHumidity">--%</strong>
                <small>Moisture in the air</small>
            </div>
        </article>

        <article class="bubble-card bubble-pink">
            <div class="bubble-icon">◉</div>
            <div class="bubble-info">
                <span>Barometric Pressure</span>
                <strong id="bubblePressure">-- hPa</strong>
                <small>Atmospheric pressure</small>
            </div>
        </article>

        <article class="bubble-card bubble-orange">
            <div class="bubble-icon">➤</div>
            <div class="bubble-info">
                <span>Wind Direction</span>
                <strong id="bubbleWind">--°</strong>
                <small id="bubbleWindLabel">Waiting for data</small>
            </div>
        </article>
    `;

    // Insert bubbles between header and compass section
    overview.parentNode.insertBefore(section, overview);

    // Read values from the original dashboard
    function updateBubbles() {

        const temperature = document.getElementById("temperature");
        const humidity = document.getElementById("humidity");
        const pressure = document.getElementById("pressure");

        const compassValue = document.getElementById("compassValue");
        const compassLabel = document.getElementById("compassLabel");

        const bubbleTemperature = document.getElementById("bubbleTemperature");
        const bubbleHumidity = document.getElementById("bubbleHumidity");
        const bubblePressure = document.getElementById("bubblePressure");
        const bubbleWind = document.getElementById("bubbleWind");
        const bubbleWindLabel = document.getElementById("bubbleWindLabel");

        if (temperature && bubbleTemperature) {
            bubbleTemperature.textContent =
                temperature.textContent.trim();
        }

        if (humidity && bubbleHumidity) {
            bubbleHumidity.textContent =
                humidity.textContent.trim();
        }

        if (pressure && bubblePressure) {
            bubblePressure.textContent =
                pressure.textContent.trim();
        }

        if (compassValue && bubbleWind) {
            bubbleWind.textContent =
                compassValue.textContent.trim();
        }

        if (compassLabel && bubbleWindLabel) {
            bubbleWindLabel.textContent =
                compassLabel.textContent.trim();
        }
    }

    // Initial display
    updateBubbles();

    // Automatically follow ThingSpeak dashboard updates
    const sourceElements = [
        "temperature",
        "humidity",
        "pressure",
        "compassValue",
        "compassLabel"
    ];

    const observer = new MutationObserver(updateBubbles);

    sourceElements.forEach(id => {

        const element = document.getElementById(id);

        if (element) {
            observer.observe(element, {
                childList: true,
                subtree: true,
                characterData: true
            });
        }
    });

    // Backup refresh
    setInterval(updateBubbles, 1000);

});
