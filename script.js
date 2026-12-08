
// ============================================
// ROUTEGUARD - COMPLETE FRONTEND JAVASCRIPT
// ============================================

// CONFIGURATION
const API_BASE = "";
const MAX_GPS_ACCURACY = 50;
const DEVIATION_THRESHOLD = 60;

// APPLICATION STATE
let routeMap = null;
let originalRoute = [];
let originalRouteLayer = null;

let currentMarker = null;
let accuracyCircle = null;
let startMarker = null;
let destinationMarker = null;

let currentJourneyId = null;
let isNavigating = false;
let gpsWatchId = null;

let previousHeading = null;
let previousDeviationState = false;
let warningHistory = [];

// ============================================
// HTML ELEMENTS
// ============================================

const startInput = document.getElementById("start");
const destinationInput = document.getElementById("destination");

const findRouteButton = document.getElementById("findRoute");
const startNavigationButton = document.getElementById("startNavigation");
const stopNavigationButton = document.getElementById("stopNavigation");

const statusElement = document.getElementById("status");

// ============================================
// STATUS MESSAGE
// ============================================

function showStatus(message) {
    if (statusElement) {
        statusElement.textContent = message;
    }

    console.log("RouteGuard:", message);
}

// ============================================
// API HELPER
// ============================================

async function apiRequest(endpoint, options = {}) {

    const response = await fetch(API_BASE + endpoint, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        }
    });

    let data;

    try {
        data = await response.json();
    } catch {
        throw new Error(
            "Server returned an invalid response. HTTP " + response.status
        );
    }

    if (!response.ok) {
        throw new Error(
            data.error || "Server request failed. HTTP " + response.status
        );
    }

    return data;
}

// ============================================
// INITIALIZE MAP
// ============================================

function initializeMap() {

    if (typeof L === "undefined") {
        showStatus("Leaflet could not load. Check your internet connection.");
        return;
    }

    const mapContainer = document.getElementById("map");

    if (!mapContainer) {
        console.error("Map container not found.");
        return;
    }

    if (routeMap) return;

    routeMap = L.map("map").setView(
        [10.6583, 77.0085],
        13
    );

    const tileLayer = L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
            attribution: "&copy; OpenStreetMap contributors",
            maxZoom: 19
        }
    );

    tileLayer.addTo(routeMap);

    tileLayer.on("tileerror", function () {
        showStatus("Map tiles could not load. Check your internet connection.");
    });

    routeMap.whenReady(function () {
        routeMap.invalidateSize();
        console.log("RouteGuard map initialized.");
    });

    setTimeout(function () {
        routeMap.invalidateSize();
    }, 300);
}

// ============================================
// LOCATION SEARCH
// ============================================

async function geocodeLocation(locationName) {

    const url = new URL(
        "https://nominatim.openstreetmap.org/search"
    );

    url.searchParams.set("q", locationName);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "1");

    const response = await fetch(url);

    if (!response.ok) {
        throw new Error("Location search service is unavailable.");
    }

    const results = await response.json();

    if (!results.length) {
        throw new Error("Location not found: " + locationName);
    }

    return [
        Number(results[0].lat),
        Number(results[0].lon)
    ];
}

// ============================================
// DISTANCE CALCULATION
// ============================================

function distanceFromSegment(point, start, end) {

    const latScale = 111320;

    const lonScale =
        111320 * Math.cos(point[0] * Math.PI / 180);

    const px = point[1] * lonScale;
    const py = point[0] * latScale;

    const ax = start[1] * lonScale;
    const ay = start[0] * latScale;

    const bx = end[1] * lonScale;
    const by = end[0] * latScale;

    const dx = bx - ax;
    const dy = by - ay;

    const lengthSquared = dx * dx + dy * dy;

    if (lengthSquared === 0) {
        return Math.hypot(px - ax, py - ay);
    }

    let t = (
        (px - ax) * dx +
        (py - ay) * dy
    ) / lengthSquared;

    t = Math.max(0, Math.min(1, t));

    const nearestX = ax + t * dx;
    const nearestY = ay + t * dy;

    return Math.hypot(
        px - nearestX,
        py - nearestY
    );
}

function getDistanceFromRoute(position) {

    if (originalRoute.length < 2) {
        return 0;
    }

    let minimumDistance = Infinity;

    for (let i = 0; i < originalRoute.length - 1; i++) {

        const distance = distanceFromSegment(
            position,
            originalRoute[i],
            originalRoute[i + 1]
        );

        minimumDistance = Math.min(
            minimumDistance,
            distance
        );
    }

    return minimumDistance;
}

// ============================================
// FIND ORIGINAL ROUTE
// ============================================

async function findOriginalRoute() {

    if (!startInput || !destinationInput) {
        showStatus("Location input fields are missing.");
        return;
    }

    const start = startInput.value.trim();
    const destination = destinationInput.value.trim();

    if (!start || !destination) {
        showStatus("Enter both starting location and destination.");
        return;
    }

    if (isNavigating) {
        showStatus("Stop navigation before planning another route.");
        return;
    }

    if (!routeMap) {
        showStatus("Map is not initialized.");
        return;
    }

    findRouteButton.disabled = true;

    showStatus("Searching for locations and calculating your route...");

    try {

        const startCoordinates = await geocodeLocation(start);
        const destinationCoordinates = await geocodeLocation(destination);

        const routeUrl =
            "https://router.project-osrm.org/route/v1/driving/" +
            startCoordinates[1] + "," +
            startCoordinates[0] + ";" +
            destinationCoordinates[1] + "," +
            destinationCoordinates[0] +
            "?overview=full&geometries=geojson";

        const routeResponse = await fetch(routeUrl);

        if (!routeResponse.ok) {
            throw new Error("Routing service is unavailable.");
        }

        const routeData = await routeResponse.json();

        if (
            routeData.code !== "Ok" ||
            !routeData.routes ||
            !routeData.routes.length
        ) {
            throw new Error("No driving route was found.");
        }

        const coordinates =
            routeData.routes[0].geometry.coordinates;

        const newRoute = coordinates.map(function (point) {
            return [point[1], point[0]];
        });

        // Save journey to backend

        const journey = await apiRequest(
            "/api/journeys",
            {
                method: "POST",
                body: JSON.stringify({
                    start_location: start,
                    destination: destination
                })
            }
        );

        // Update original route after journey is saved

        currentJourneyId = journey.journey_id;
        originalRoute = newRoute;

        // Remove previous route

        if (originalRouteLayer) {
            routeMap.removeLayer(originalRouteLayer);
        }

        if (startMarker) {
            routeMap.removeLayer(startMarker);
        }

        if (destinationMarker) {
            routeMap.removeLayer(destinationMarker);
        }

        // Draw locked original route

        originalRouteLayer = L.polyline(
            originalRoute,
            {
                color: "#2563eb",
                weight: 6,
                opacity: 0.85
            }
        ).addTo(routeMap);

        startMarker = L.marker(startCoordinates)
            .addTo(routeMap)
            .bindPopup("Journey Start");

        destinationMarker = L.marker(destinationCoordinates)
            .addTo(routeMap)
            .bindPopup("Journey Destination");

        routeMap.fitBounds(
            originalRouteLayer.getBounds(),
            { padding: [40, 40] }
        );

        previousDeviationState = false;
        previousHeading = null;
        warningHistory = [];

        renderWarningHistory();

        updateDeviationPanel(
            NaN,
            "normal",
            "Original route created. Start navigation when ready."
        );

        showStatus(
            "Original route created and saved. Journey ID: " +
            currentJourneyId
        );

        await loadDashboard();

    } catch (error) {

        console.error("Route planning error:", error);

        showStatus(error.message);

    } finally {

        findRouteButton.disabled = false;
    }
}

// ============================================
// START LIVE GPS NAVIGATION
// ============================================

function startNavigation() {

    if (!routeMap || originalRoute.length < 2) {
        showStatus("Find and save your original route first.");
        return;
    }

    if (!currentJourneyId) {
        showStatus("Journey has not been saved. Find your route again.");
        return;
    }

    if (!navigator.geolocation) {
        showStatus("Your browser does not support GPS location.");
        return;
    }

    if (!window.isSecureContext) {
        showStatus("GPS requires HTTPS or localhost.");
        return;
    }

    if (isNavigating) {
        showStatus("Navigation is already active.");
        return;
    }

    isNavigating = true;

    previousHeading = null;
    previousDeviationState = false;

    showStatus("Requesting your live GPS location...");

    gpsWatchId = navigator.geolocation.watchPosition(
        handleLocationUpdate,
        handleLocationError,
        {
            enableHighAccuracy: true,
            maximumAge: 0,
            timeout: 20000
        }
    );

}

// ============================================
// HANDLE LIVE GPS UPDATE
// ============================================

async function handleLocationUpdate(position) {

    if (!isNavigating) return;

    const coordinates = position.coords;

    const currentPosition = [
        coordinates.latitude,
        coordinates.longitude
    ];

    // Update live location marker

    if (currentMarker) {

        currentMarker.setLatLng(currentPosition);

    } else {

        currentMarker = L.circleMarker(
            currentPosition,
            {
                radius: 9,
                color: "#ffffff",
                weight: 3,
                fillColor: "#16a34a",
                fillOpacity: 1
            }
        ).addTo(routeMap).bindPopup("Your Live Location");

        routeMap.setView(currentPosition, 16);
    }

    // Update GPS accuracy circle

    if (accuracyCircle) {

        accuracyCircle.setLatLng(currentPosition);
        accuracyCircle.setRadius(coordinates.accuracy);

    } else {

        accuracyCircle = L.circle(
            currentPosition,
            {
                radius: coordinates.accuracy,
                color: "#16a34a",
                weight: 1,
                fillOpacity: 0.08
            }
        ).addTo(routeMap);
    }

    // IMPORTANT:
    // Save GPS even when accuracy is poor.
    // Pause deviation detection until GPS becomes reliable.

    if (coordinates.accuracy > MAX_GPS_ACCURACY) {

        await saveGpsRecord(position, 0, 0);

        if (!isNavigating) return;

        updateDeviationPanel(
            NaN,
            "error",
            "GPS detected, but accuracy is approximately " +
            Math.round(coordinates.accuracy) +
            " metres. Waiting for a better GPS signal."
        );

        showStatus(
            "GPS detected. Accuracy: " +
            Math.round(coordinates.accuracy) +
            " metres. GPS record saved. Deviation checking paused."
        );

        return;
    }

    // Calculate distance from original route

    const distance = getDistanceFromRoute(currentPosition);

    // Calculate heading change

    let headingChange = 0;

    if (
        coordinates.heading !== null &&
        previousHeading !== null
    ) {

        headingChange = Math.abs(
            (
                (coordinates.heading - previousHeading + 540) % 360
            ) - 180
        );
    }

    if (coordinates.heading !== null) {
        previousHeading = coordinates.heading;
    }

    // Detect deviation

    const isDeviating = distance > DEVIATION_THRESHOLD;

    if (isDeviating) {

        updateDeviationPanel(
            distance,
            "warning",
            "You have moved away from your original route. Return when it is safe."
        );

        showStatus(
            "Route deviation detected: " +
            Math.round(distance) +
            " metres from original route."
        );

        if (!previousDeviationState) {
            addWarningToHistory(distance);
        }

    } else {

        updateDeviationPanel(
            distance,
            "normal",
            "You are following your original route."
        );

        showStatus("You are following your original route.");
    }

    previousDeviationState = isDeviating;

    // Save GPS information

    await saveGpsRecord(position, distance, headingChange);

    if (!isNavigating) return;

    // Request ML prediction

    const prediction = await getMLPrediction(
        position,
        distance,
        headingChange
    );

    if (prediction) {
        console.log("ML prediction:", prediction);
    }
}

// ============================================
// GPS ERROR HANDLER
// ============================================

function handleLocationError(error) {

    console.error("GPS error:", error);

    let message = "Unable to retrieve your GPS location.";

    if (error.code === 1) {

        message =
            "Location permission denied. Allow location access in your browser.";

    } else if (error.code === 2) {

        message =
            "GPS position is unavailable. Try again outdoors.";

    } else if (error.code === 3) {

        message =
            "GPS request timed out. Waiting for another location update.";
    }

    showStatus(message);
}

// ============================================
// STOP NAVIGATION
// ============================================

function stopNavigation() {

    if (!isNavigating) {
        showStatus("Navigation is already stopped.");
        return;
    }

    isNavigating = false;

    if (gpsWatchId !== null) {

        navigator.geolocation.clearWatch(gpsWatchId);

        gpsWatchId = null;
    }

    showStatus("Live navigation stopped.");

    updateDeviationPanel(
        NaN,
        "normal",
        "Navigation stopped. Your original route remains available."
    );
}

// ============================================
// SAVE GPS RECORD
// ============================================

async function saveGpsRecord(position, distance, headingChange) {

    if (!currentJourneyId) {
        console.error("Cannot save GPS: Journey ID is missing.");
        return false;
    }

    try {

        const coordinates = position.coords;

        await apiRequest(
            "/api/gps",
            {
                method: "POST",
                body: JSON.stringify({
                    journey_id: currentJourneyId,
                    latitude: coordinates.latitude,
                    longitude: coordinates.longitude,
                    accuracy: coordinates.accuracy,
                    speed: coordinates.speed,
                    heading: coordinates.heading,
                    heading_change: headingChange,
                    distance_from_route: distance
                })
            }
        );

        console.log(
            "GPS record saved successfully. Accuracy:",
            coordinates.accuracy,
            "metres."
        );

        // Refresh dashboard

        await loadDashboardStats();

        return true;

    } catch (error) {

        console.error("GPS storage error:", error);

        showStatus(
            "GPS detected, but saving failed: " + error.message
        );

        return false;
    }
}

// ============================================
// MACHINE LEARNING PREDICTION
// ============================================

async function getMLPrediction(
    position,
    distance,
    headingChange
) {

    try {

        const coordinates = position.coords;

        const result = await apiRequest(
            "/api/ml/predict",
            {
                method: "POST",
                body: JSON.stringify({
                    gps_accuracy: coordinates.accuracy,
                    speed: coordinates.speed || 0,
                    distance_from_route: distance,
                    heading_change: headingChange
                })
            }
        );

        return result;

    } catch (error) {

        console.error("ML prediction error:", error);

        return null;
    }
}

// ============================================
// DEVIATION PANEL
// ============================================

function updateDeviationPanel(distance, state, message) {

    const status = document.getElementById("deviationStatus");
    const distanceElement = document.getElementById("deviationDistance");
    const messageElement = document.getElementById("deviationMessage");

    if (!status || !distanceElement || !messageElement) return;

    status.className = "deviation-status";

    if (state === "warning") {

        status.classList.add("warning");
        status.textContent = "Route Deviation";

    } else if (state === "error") {

        status.classList.add("error");
        status.textContent = "GPS Accuracy Issue";

    } else {

        status.textContent = "Route Protected";
    }

    distanceElement.textContent = Number.isFinite(distance)
        ? Math.round(distance)
        : "--";

    messageElement.textContent = message;
}

// ============================================
// WARNING HISTORY
// ============================================

function addWarningToHistory(distance) {

    warningHistory.unshift({
        distance: Math.round(distance),
        time: new Date().toLocaleTimeString()
    });

    renderWarningHistory();
}

function renderWarningHistory() {

    const container = document.getElementById("warningHistory");

    if (!container) return;

    container.innerHTML = "";

    if (!warningHistory.length) {

        const empty = document.createElement("p");

        empty.className = "warning-empty";
        empty.textContent = "No deviation warnings recorded.";

        container.appendChild(empty);

        return;
    }

    warningHistory.forEach(function (warning) {

        const item = document.createElement("div");

        item.className = "warning-item";

        item.textContent =
            "Deviation: " +
            warning.distance +
            " metres | " +
            warning.time;

        container.appendChild(item);
    });
}

// ============================================
// DASHBOARD STATISTICS
// ============================================

async function loadDashboardStats() {

    try {

        const data = await apiRequest("/api/dashboard/stats");

        const totalJourneys = document.getElementById("totalJourneys");
        const totalGpsRecords = document.getElementById("totalGpsRecords");
        const totalDeviations = document.getElementById("totalDeviations");

        if (totalJourneys) {
            totalJourneys.textContent = data.total_journeys ?? 0;
        }

        if (totalGpsRecords) {
            totalGpsRecords.textContent = data.total_gps_records ?? 0;
        }

        if (totalDeviations) {
            totalDeviations.textContent = data.total_deviations ?? 0;
        }

    } catch (error) {

        console.error("Dashboard statistics error:", error);
    }
}

// ============================================
// JOURNEY HISTORY
// ============================================

async function loadJourneyHistory() {

    const tableBody = document.getElementById("journeyHistory");

    if (!tableBody) return;

    try {

        const journeys = await apiRequest("/api/journeys");

        tableBody.innerHTML = "";

        if (!journeys.length) {

            tableBody.innerHTML =
                '<tr><td colspan="5" class="empty-state">No journeys recorded yet.</td></tr>';

            return;
        }

        journeys.forEach(function (journey) {

            const row = document.createElement("tr");

            const values = [
                journey.id,
                journey.start_location,
                journey.destination,
                journey.created_at
                    ? new Date(journey.created_at).toLocaleString()
                    : "Not available"
            ];

            values.forEach(function (value) {

                const cell = document.createElement("td");

                cell.textContent = value ?? "--";

                row.appendChild(cell);
            });

            const actionCell = document.createElement("td");

            const button = document.createElement("button");

            button.textContent = "AI Summary";
            button.type = "button";
            button.style.width = "auto";
            button.style.marginTop = "0";
            button.style.padding = "8px 12px";

            button.addEventListener("click", function (event) {
                event.preventDefault();
                generateAssistantSummary(journey.id);
            });

            actionCell.appendChild(button);
            row.appendChild(actionCell);

            tableBody.appendChild(row);
        });

    } catch (error) {

        console.error("Journey history error:", error);

        tableBody.innerHTML =
            '<tr><td colspan="5">Could not load journey history.</td></tr>';
    }
}

// ============================================
// REFRESH DASHBOARD
// ============================================

async function loadDashboard() {

    await Promise.all([
        loadDashboardStats(),
        loadJourneyHistory()
    ]);
}

// ============================================
// LLM JOURNEY SUMMARY
// ============================================

async function generateAssistantSummary(journeyId) {

    const output = document.getElementById("assistantOutput");

    if (!output) return;

    output.textContent = "Generating journey intelligence summary...";

    try {

        const result = await apiRequest(
            "/api/assistant/summary",
            {
                method: "POST",
                body: JSON.stringify({
                    journey_id: journeyId
                })
            }
        );

        output.textContent =
            result.summary ||
            result.message ||
            result.analysis ||
            JSON.stringify(result, null, 2);

    } catch (error) {

        output.textContent =
            "Could not generate summary: " + error.message;
    }
}

// ============================================
// BUTTON EVENTS
// ============================================

if (findRouteButton) {

    findRouteButton.addEventListener("click", function (event) {

        event.preventDefault();

        findOriginalRoute();
    });
}

if (startNavigationButton) {

    startNavigationButton.addEventListener("click", function (event) {

        event.preventDefault();

        startNavigation();
    });
}

if (stopNavigationButton) {

    stopNavigationButton.addEventListener("click", function (event) {

        event.preventDefault();

        stopNavigation();
    });
}

// ============================================
// INITIAL APPLICATION STARTUP
// ============================================

function startRouteGuard() {

    initializeMap();

    loadDashboard();

    renderWarningHistory();

    console.log("RouteGuard frontend loaded successfully.");
}

if (document.readyState === "loading") {

    document.addEventListener(
        "DOMContentLoaded",
        startRouteGuard
    );

} else {

    startRouteGuard();
}
