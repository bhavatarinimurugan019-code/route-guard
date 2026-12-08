
// ==========================================
// ROUTEGUARD - COMPLETE NAVIGATION SYSTEM
// ==========================================

// MAP INITIALIZATION

const map = L.map("map").setView([10.6583, 77.0085], 13);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors"
}).addTo(map);


// ==========================================
// GLOBAL VARIABLES
// ==========================================

let routeCoordinates = [];
let routeLine = null;
let startMarker = null;
let destinationMarker = null;
let currentMarker = null;

let activeJourneyId = null;
let watchId = null;
let isNavigating = false;

let previousHeading = null;
let previousDeviationState = false;
let warningCount = 0;

const DEVIATION_THRESHOLD = 60;
const MAX_GPS_ACCURACY = 30;


// ==========================================
// HTML ELEMENTS
// ==========================================

const startInput = document.getElementById("start");
const destinationInput = document.getElementById("destination");

const statusElement = document.getElementById("status");

const findRouteButton = document.getElementById("findRoute");
const startNavigationButton = document.getElementById("startNavigation");
const stopNavigationButton = document.getElementById("stopNavigation");

const totalJourneysElement = document.getElementById("totalJourneys");
const totalGpsRecordsElement = document.getElementById("totalGpsRecords");
const totalDeviationsElement = document.getElementById("totalDeviations");

const journeyHistoryElement = document.getElementById("journeyHistory");
const assistantOutputElement = document.getElementById("assistantOutput");

const deviationStatusElement = document.getElementById("deviationStatus");
const deviationDistanceElement = document.getElementById("deviationDistance");
const deviationMessageElement = document.getElementById("deviationMessage");
const warningHistoryElement = document.getElementById("warningHistory");


// ==========================================
// STATUS
// ==========================================

function showStatus(message) {
    if (statusElement) {
        statusElement.textContent = message;
    }
}


// ==========================================
// DEVIATION PANEL
// ==========================================

function updateDeviationPanel(distance, state, message) {

    if (deviationDistanceElement) {
        deviationDistanceElement.textContent =
            Number.isFinite(distance) ? Math.round(distance) : "--";
    }

    if (deviationStatusElement) {
        deviationStatusElement.className = "deviation-status";

        if (state === "warning") {
            deviationStatusElement.textContent = "Deviation Detected";
            deviationStatusElement.classList.add("warning");
        } else if (state === "error") {
            deviationStatusElement.textContent = "GPS Unavailable";
            deviationStatusElement.classList.add("error");
        } else if (state === "waiting") {
            deviationStatusElement.textContent = "Waiting for GPS";
        } else {
            deviationStatusElement.textContent = "On Original Route";
        }
    }

    if (deviationMessageElement) {
        deviationMessageElement.textContent = message;
    }
}


// ==========================================
// WARNING HISTORY
// ==========================================

function addWarningToHistory(distance) {

    if (!warningHistoryElement) return;

    warningCount++;

    const emptyMessage =
        warningHistoryElement.querySelector(".warning-empty");

    if (emptyMessage) {
        emptyMessage.remove();
    }

    const warningItem = document.createElement("div");

    warningItem.className = "warning-item";

    const time = new Date().toLocaleTimeString();

    warningItem.textContent =
        `Warning ${warningCount} | ${time} | ${Math.round(distance)} metres from original route`;

    warningHistoryElement.prepend(warningItem);

    // Keep the latest 10 warnings in the interface

    while (warningHistoryElement.children.length > 10) {
        warningHistoryElement.lastElementChild.remove();
    }
}


// ==========================================
// LOCATION SEARCH
// ==========================================

async function searchLocation(place) {

    const url =
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(place)}`;

    const response = await fetch(url);

    if (!response.ok) {
        throw new Error("Location search failed.");
    }

    const results = await response.json();

    if (!results.length) {
        throw new Error(`Location not found: ${place}`);
    }

    return [
        Number(results[0].lat),
        Number(results[0].lon)
    ];
}


// ==========================================
// FIND LOCKED ROUTE
// ==========================================

async function findRoute() {

    if (isNavigating) {
        showStatus("Stop the current journey before planning another route.");
        return;
    }

    const start = startInput.value.trim();
    const destination = destinationInput.value.trim();

    if (!start || !destination) {
        showStatus("Enter both starting point and destination.");
        return;
    }

    try {

        showStatus("Finding your original route...");

        const startCoordinates = await searchLocation(start);
        const destinationCoordinates = await searchLocation(destination);

        const url =
            `https://router.project-osrm.org/route/v1/driving/` +
            `${startCoordinates[1]},${startCoordinates[0]};` +
            `${destinationCoordinates[1]},${destinationCoordinates[0]}` +
            `?overview=full&geometries=geojson`;

        const response = await fetch(url);

        if (!response.ok) {
            throw new Error("Routing service unavailable.");
        }

        const data = await response.json();

        if (!data.routes || !data.routes.length) {
            throw new Error("No route found.");
        }

        routeCoordinates = data.routes[0].geometry.coordinates.map(
            point => [point[1], point[0]]
        );

        if (routeLine) map.removeLayer(routeLine);
        if (startMarker) map.removeLayer(startMarker);
        if (destinationMarker) map.removeLayer(destinationMarker);
        if (currentMarker) map.removeLayer(currentMarker);

        currentMarker = null;

        routeLine = L.polyline(routeCoordinates, {
            color: "#2563eb",
            weight: 6
        }).addTo(map);

        startMarker = L.marker(startCoordinates)
            .addTo(map)
            .bindPopup("Starting Location");

        destinationMarker = L.marker(destinationCoordinates)
            .addTo(map)
            .bindPopup("Destination");

        map.fitBounds(routeLine.getBounds());

        previousDeviationState = false;
        warningCount = 0;

        if (warningHistoryElement) {
            warningHistoryElement.innerHTML =
                '<p class="warning-empty">No deviation warnings recorded.</p>';
        }

        updateDeviationPanel(
            NaN,
            "waiting",
            "Original route created. Start navigation to monitor route deviation."
        );

        showStatus("Original route created and locked.");

    } catch (error) {
        showStatus(error.message);
    }
}


// ==========================================
// CREATE JOURNEY
// ==========================================

async function createJourney() {

    const response = await fetch("/api/journeys", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            start_location: startInput.value.trim(),
            destination: destinationInput.value.trim()
        })
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Could not save journey.");
    }

    return data.journey_id;
}


// ==========================================
// DISTANCE FROM ORIGINAL ROUTE
// ==========================================

function getDistanceFromRoute(position) {

    if (!routeCoordinates.length) return Infinity;

    const currentPoint = map.latLngToLayerPoint(position);

    let minimumDistance = Infinity;

    for (let i = 0; i < routeCoordinates.length - 1; i++) {

        const start = map.latLngToLayerPoint(routeCoordinates[i]);
        const end = map.latLngToLayerPoint(routeCoordinates[i + 1]);

        const dx = end.x - start.x;
        const dy = end.y - start.y;

        const lengthSquared = dx * dx + dy * dy;

        let t = 0;

        if (lengthSquared !== 0) {

            t = (
                (currentPoint.x - start.x) * dx +
                (currentPoint.y - start.y) * dy
            ) / lengthSquared;
        }

        t = Math.max(0, Math.min(1, t));

        const nearestPoint = L.point(
            start.x + t * dx,
            start.y + t * dy
        );

        const nearestLatLng = map.layerPointToLatLng(nearestPoint);

        const distance = map.distance(position, nearestLatLng);

        minimumDistance = Math.min(minimumDistance, distance);
    }

    return minimumDistance;
}


// ==========================================
// SAVE GPS RECORD
// ==========================================

async function saveGpsRecord(position, distance, headingChange) {

    if (!activeJourneyId) return;

    const coordinates = position.coords;

    try {

        const response = await fetch("/api/gps", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                journey_id: activeJourneyId,
                latitude: coordinates.latitude,
                longitude: coordinates.longitude,
                accuracy: coordinates.accuracy,
                speed: coordinates.speed === null
                    ? null
                    : coordinates.speed * 3.6,
                heading: coordinates.heading,
                heading_change: headingChange,
                distance_from_route: distance
            })
        });

        if (!response.ok) {
            console.error("GPS record could not be saved.");
            return;
        }

        loadDashboardStats();

    } catch (error) {
        console.error("GPS storage error:", error);
    }
}


// ==========================================
// MACHINE LEARNING PREDICTION
// ==========================================

async function getMLPrediction(position, distance, headingChange) {

    const coordinates = position.coords;

    try {

        const response = await fetch("/api/ml/predict", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                gps_accuracy: coordinates.accuracy,
                speed: coordinates.speed === null
                    ? 0
                    : coordinates.speed * 3.6,
                distance_from_route: distance,
                heading_change: headingChange
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "ML prediction failed.");
        }

        return data;

    } catch (error) {
        console.error("ML prediction error:", error);
        return null;
    }
}


// ==========================================
// HANDLE GPS LOCATION
// ==========================================

async function handleLocationUpdate(position) {

    if (!isNavigating) return;

    const coordinates = position.coords;

    const currentPosition = [
        coordinates.latitude,
        coordinates.longitude
    ];

    if (coordinates.accuracy > MAX_GPS_ACCURACY) {

        updateDeviationPanel(
            NaN,
            "error",
            `GPS accuracy is approximately ${Math.round(coordinates.accuracy)} metres. Waiting for a more accurate location.`
        );

        showStatus("GPS accuracy is low. Waiting for a better GPS signal.");

        return;
    }

    const distance = getDistanceFromRoute(currentPosition);

    let headingChange = 0;

    if (
        coordinates.heading !== null &&
        previousHeading !== null
    ) {

        headingChange = Math.abs(
            ((coordinates.heading - previousHeading + 540) % 360) - 180
        );
    }

    if (coordinates.heading !== null) {
        previousHeading = coordinates.heading;
    }

    // Update current location marker

    if (currentMarker) {

        currentMarker.setLatLng(currentPosition);

    } else {

        currentMarker = L.marker(currentPosition)
            .addTo(map)
            .bindPopup("Current Location");
    }

    // Determine route deviation

    const isDeviating = distance > DEVIATION_THRESHOLD;

    if (isDeviating) {

        updateDeviationPanel(
            distance,
            "warning",
            "You have moved away from your original route. Return to the original route when it is safe."
        );

        showStatus(
            `Route deviation detected: ${Math.round(distance)} metres from the original route.`
        );

        // Record warning only when crossing into deviation state

        if (!previousDeviationState) {
            addWarningToHistory(distance);
        }

    } else {

        updateDeviationPanel(
            distance,
            "normal",
            "You are following your original route. No automatic rerouting is being performed."
        );

        showStatus("You are following your locked route.");
    }

    previousDeviationState = isDeviating;

    // Save GPS record

    saveGpsRecord(position, distance, headingChange);

    // Request ML prediction

    const prediction = await getMLPrediction(
        position,
        distance,
        headingChange
    );

    if (!isNavigating) return;

    if (prediction && prediction.status === "model_not_trained") {

        console.info("ML model is not trained yet.");

    } else if (
        prediction &&
        prediction.deviation_prediction !== undefined
    ) {

        console.info(
            "ML prediction:",
            prediction.deviation_prediction,
            "Risk:",
            prediction.risk_probability
        );

    } else if (
        prediction &&
        prediction.status === "model_error"
    ) {

        console.warn("ML model error:", prediction.message);
    }
}


// ==========================================
// GPS ERROR
// ==========================================

function handleLocationError(error) {

    let message = "GPS location unavailable.";

    if (error.code === 1) {
        message = "Location permission denied. Allow location access.";
    } else if (error.code === 2) {
        message = "GPS position unavailable.";
    } else if (error.code === 3) {
        message = "GPS request timed out. Waiting for another update.";
    }

    updateDeviationPanel(
        NaN,
        "error",
        message
    );

    showStatus(message);
}


// ==========================================
// START NAVIGATION
// ==========================================

async function startNavigation() {

    if (!routeCoordinates.length) {
        showStatus("Find a route before starting navigation.");
        return;
    }

    if (!navigator.geolocation) {
        showStatus("GPS is not supported by this browser.");
        return;
    }

    if (isNavigating) return;

    try {

        activeJourneyId = await createJourney();

        isNavigating = true;

        previousHeading = null;
        previousDeviationState = false;

        updateDeviationPanel(
            NaN,
            "waiting",
            "Waiting for an accurate GPS location."
        );

        watchId = navigator.geolocation.watchPosition(
            handleLocationUpdate,
            handleLocationError,
            {
                enableHighAccuracy: true,
                maximumAge: 0,
                timeout: 15000
            }
        );

        showStatus("Navigation started. Original route is locked.");

        loadDashboard();

    } catch (error) {

        isNavigating = false;
        activeJourneyId = null;

        showStatus(error.message);
    }
}


// ==========================================
// STOP NAVIGATION
// ==========================================

function stopNavigation() {

    isNavigating = false;

    if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
    }

    activeJourneyId = null;
    previousHeading = null;
    previousDeviationState = false;

    updateDeviationPanel(
        NaN,
        "waiting",
        "Navigation stopped. Start a new journey to resume monitoring."
    );

    showStatus("Navigation stopped.");

    loadDashboard();
}


// ==========================================
// DASHBOARD STATISTICS
// ==========================================

async function loadDashboardStats() {

    try {

        const response = await fetch("/api/dashboard/stats");

        if (!response.ok) {
            throw new Error("Could not load dashboard statistics.");
        }

        const data = await response.json();

        if (totalJourneysElement) {
            totalJourneysElement.textContent = data.total_journeys;
        }

        if (totalGpsRecordsElement) {
            totalGpsRecordsElement.textContent = data.total_gps_records;
        }

        if (totalDeviationsElement) {
            totalDeviationsElement.textContent = data.total_deviations;
        }

    } catch (error) {

        console.error("Dashboard statistics error:", error);
    }
}


// ==========================================
// JOURNEY HISTORY
// ==========================================

async function loadJourneyHistory() {

    if (!journeyHistoryElement) return;

    try {

        const response = await fetch("/api/journeys");

        if (!response.ok) {
            throw new Error("Could not load journey history.");
        }

        const journeys = await response.json();

        journeyHistoryElement.innerHTML = "";

        if (!journeys.length) {

            journeyHistoryElement.innerHTML =
                '<tr><td colspan="5">No journeys recorded yet.</td></tr>';

            return;
        }

        journeys.forEach(journey => {

            const row = document.createElement("tr");

            const values = [
                journey.id,
                journey.start_location,
                journey.destination,
                journey.created_at
            ];

            values.forEach(value => {

                const cell = document.createElement("td");
                cell.textContent = value ?? "";

                row.appendChild(cell);
            });

            const actionCell = document.createElement("td");

            const summaryButton = document.createElement("button");

            summaryButton.textContent = "AI Summary";

            summaryButton.addEventListener("click", () => {
                getAssistantSummary(journey.id);
            });

            actionCell.appendChild(summaryButton);
            row.appendChild(actionCell);

            journeyHistoryElement.appendChild(row);
        });

    } catch (error) {

        console.error("Journey history error:", error);
    }
}


// ==========================================
// LOAD DASHBOARD
// ==========================================

async function loadDashboard() {

    await Promise.all([
        loadDashboardStats(),
        loadJourneyHistory()
    ]);
}


// ==========================================
// LLM JOURNEY SUMMARY
// ==========================================

async function getAssistantSummary(journeyId) {

    if (assistantOutputElement) {
        assistantOutputElement.textContent =
            "Generating journey analysis...";
    }

    try {

        const response = await fetch("/api/assistant/summary", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                journey_id: journeyId
            })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "AI summary failed.");
        }

        assistantOutputElement.textContent = data.summary;

    } catch (error) {

        if (assistantOutputElement) {
            assistantOutputElement.textContent = error.message;
        }
    }
}


// ==========================================
// BUTTON EVENTS
// ==========================================

if (findRouteButton) {
    findRouteButton.addEventListener("click", findRoute);
}

if (startNavigationButton) {
    startNavigationButton.addEventListener("click", startNavigation);
}

if (stopNavigationButton) {
    stopNavigationButton.addEventListener("click", stopNavigation);
}


// ==========================================
// INITIAL LOAD
// ==========================================

loadDashboard();

updateDeviationPanel(
    NaN,
    "waiting",
    "Plan a journey and start navigation to activate route protection."
);
