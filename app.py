
from flask import Flask, send_from_directory, request, jsonify
from typing import Any, cast
from database import get_connection, initialize_database
from llm_assistant import generate_journey_summary
from ml_model import predict_deviation

app = Flask(__name__)


def response_records(data: Any) -> list[dict[str, Any]]:
    if not isinstance(data, list):
        return []
    return cast(list[dict[str, Any]], data)

# Initialize Supabase tables
initialize_database()


# ---------------- HOME ----------------

@app.route("/")
def home():
    return send_from_directory(".", "index.html")


@app.route("/style.css")
def css():
    return send_from_directory(".", "style.css")


@app.route("/script.js")
def javascript():
    return send_from_directory(".", "script.js")


# ---------------- HEALTH CHECK ----------------

@app.route("/api/health")
def health():
    return jsonify({
        "status": "success",
        "message": "RouteGuard backend is running"
    })


# ---------------- CREATE JOURNEY ----------------

@app.route("/api/journeys", methods=["POST"])
def create_journey():

    data = request.get_json(silent=True) or {}

    start = data.get("start_location")
    destination = data.get("destination")

    if not isinstance(start, str) or not isinstance(destination, str):
        return jsonify({"error": "Valid start and destination are required"}), 400

    start = start.strip()
    destination = destination.strip()

    if not start or not destination:
        return jsonify({"error": "Start and destination are required"}), 400

    try:
        connection = get_connection()
        response = connection.table("journeys").insert({
            "start_location": start,
            "destination": destination
        }).execute()

        created_records = response_records(response.data)
        if not created_records:
            raise RuntimeError("Supabase returned no journey")

        journey_id = created_records[0]["id"]

        return jsonify({
            "message": "Journey saved successfully",
            "journey_id": journey_id
        }), 201

    except Exception:
        app.logger.exception("Journey creation failed")
        return jsonify({"error": "Could not save journey"}), 500


# ---------------- SAVE GPS DATA ----------------

@app.route("/api/gps", methods=["POST"])
def save_gps():

    data = request.get_json(silent=True) or {}

    try:
        journey_id = int(data["journey_id"])
        latitude = float(data["latitude"])
        longitude = float(data["longitude"])
        accuracy = float(data.get("accuracy", 0))
        distance = float(data.get("distance_from_route", 0))

        speed = data.get("speed")
        heading = data.get("heading")
        heading_change = data.get("heading_change")

        speed = float(speed) if speed is not None else None
        heading = float(heading) if heading is not None else None
        heading_change = (
            float(heading_change)
            if heading_change is not None else None
        )

        values = [
            latitude, longitude, accuracy, distance,
            speed, heading, heading_change
        ]

        if any(value is not None and not __import__("math").isfinite(value)
               for value in values):
            raise ValueError()

        if journey_id <= 0:
            raise ValueError()

        if not -90 <= latitude <= 90:
            raise ValueError()

        if not -180 <= longitude <= 180:
            raise ValueError()

        if accuracy < 0 or distance < 0:
            raise ValueError()

        if speed is not None and speed < 0:
            raise ValueError()

        if heading is not None and not 0 <= heading <= 360:
            raise ValueError()

        if heading_change is not None and heading_change < 0:
            raise ValueError()

    except (KeyError, ValueError, TypeError):
        return jsonify({"error": "Invalid GPS information"}), 400

    try:
        connection = get_connection()
        journey = connection.table("journeys").select("id").eq(
            "id", journey_id
        ).limit(1).execute()

        if not journey.data:
            return jsonify({"error": "Journey not found"}), 404

        connection.table("gps_records").insert({
            "journey_id": journey_id,
            "latitude": latitude,
            "longitude": longitude,
            "accuracy": accuracy,
            "speed": speed,
            "heading": heading,
            "heading_change": heading_change,
            "distance_from_route": distance
        }).execute()

        if distance > 60:
            connection.table("deviation_events").insert({
                "journey_id": journey_id,
                "distance_from_route": distance,
                "gps_accuracy": accuracy
            }).execute()

        return jsonify({
            "message": "GPS information saved successfully"
        })

    except Exception:
        app.logger.exception("GPS storage failed")
        return jsonify({"error": "Could not save GPS information"}), 500


# ---------------- JOURNEY HISTORY ----------------

@app.route("/api/journeys", methods=["GET"])
def get_journeys():

    connection = get_connection()
    response = connection.table("journeys").select("*").order(
        "id", desc=True
    ).execute()
    journeys = response_records(response.data)

    for journey in journeys:
        created_at = journey.get("created_at")
        if created_at and hasattr(created_at, "isoformat"):
            journey["created_at"] = created_at.isoformat()

    return jsonify(journeys)


# ---------------- DASHBOARD STATISTICS ----------------

@app.route("/api/dashboard/stats", methods=["GET"])
def dashboard_stats():

    connection = get_connection()
    journeys = response_records(
        connection.table("journeys").select("id").execute().data
    )
    gps_records = response_records(
        connection.table("gps_records").select("id").execute().data
    )
    deviations = response_records(
        connection.table("deviation_events").select("id").execute().data
    )

    return jsonify({
        "total_journeys": len(journeys),
        "total_gps_records": len(gps_records),
        "total_deviations": len(deviations)
    })


# ---------------- MACHINE LEARNING PREDICTION ----------------

@app.route("/api/ml/predict", methods=["POST"])
def ml_predict():

    data = request.get_json(silent=True) or {}

    try:
        gps_accuracy = float(data["gps_accuracy"])
        speed = float(data["speed"])
        distance_from_route = float(data["distance_from_route"])
        heading_change = float(data["heading_change"])

        import math

        values = [
            gps_accuracy, speed,
            distance_from_route, heading_change
        ]

        if any(not math.isfinite(value) for value in values):
            raise ValueError()

        if any(value < 0 for value in values):
            raise ValueError()

    except (KeyError, ValueError, TypeError):
        return jsonify({
            "error": "Valid GPS accuracy, speed, route distance and heading change are required"
        }), 400

    result = predict_deviation(
        gps_accuracy,
        speed,
        distance_from_route,
        heading_change
    )

    return jsonify(result)


# ---------------- LLM JOURNEY SUMMARY ----------------

@app.route("/api/assistant/summary", methods=["POST"])
def assistant_summary():

    data = request.get_json(silent=True) or {}

    try:
        journey_id = int(data["journey_id"])

        if journey_id <= 0:
            raise ValueError()

    except (KeyError, ValueError, TypeError):
        return jsonify({"error": "A valid journey ID is required"}), 400

    connection = get_connection()
    journey_response = connection.table("journeys").select("*").eq(
        "id", journey_id
    ).limit(1).execute()

    journey_records = response_records(journey_response.data)
    if not journey_records:
        return jsonify({"error": "Journey not found"}), 404

    journey = journey_records[0]
    created_at = journey.get("created_at")
    if created_at and hasattr(created_at, "isoformat"):
        journey["created_at"] = created_at.isoformat()

    gps_response = connection.table("gps_records").select(
        "speed,distance_from_route"
    ).eq("journey_id", journey_id).execute()
    gps_records = response_records(gps_response.data)

    speeds = [
        float(record["speed"])
        for record in gps_records
        if isinstance(record.get("speed"), (int, float))
    ]
    deviations = [
        float(record["distance_from_route"])
        for record in gps_records
        if isinstance(record.get("distance_from_route"), (int, float))
    ]
    gps_summary = {
        "gps_count": len(gps_records),
        "average_speed": sum(speeds) / len(speeds) if speeds else None,
        "maximum_deviation": max(deviations) if deviations else None
    }

    deviation_response = connection.table("deviation_events").select(
        "id"
    ).eq("journey_id", journey_id).execute()
    deviation_summary = {
        "deviation_count": len(response_records(deviation_response.data))
    }

    journey_data = {
        "journey": journey,
        "gps_summary": gps_summary,
        "deviation_summary": deviation_summary
    }

    result = generate_journey_summary(journey_data)

    if "error" in result:
        return jsonify(result), 500

    return jsonify(result)


# ---------------- VERCEL ENTRY POINT ----------------

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)
