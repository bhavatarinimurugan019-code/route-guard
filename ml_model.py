
import os

MODEL_PATH = "routeguard_ml_model.pkl"
DATA_PATH = "training_data.csv"

FEATURES = [
    "gps_accuracy",
    "speed",
    "distance_from_route",
    "heading_change"
]


def train_model():
    try:
        import pandas as pd
        import joblib

        from sklearn.ensemble import RandomForestClassifier
        from sklearn.model_selection import train_test_split
        from sklearn.metrics import accuracy_score

    except ImportError as error:
        raise RuntimeError(
            f"ML libraries could not be loaded: {error}"
        )

    if not os.path.exists(DATA_PATH):
        raise FileNotFoundError(
            "Training data is not available yet."
        )

    data = pd.read_csv(DATA_PATH)

    required_columns = FEATURES + ["is_deviation"]

    if not all(column in data.columns for column in required_columns):
        raise ValueError("Training data columns are incomplete.")

    data = data.dropna(subset=required_columns)

    if len(data) < 20 or data["is_deviation"].nunique() < 2:
        raise ValueError(
            "At least 20 labelled records with both classes are required."
        )

    X = data[FEATURES]
    y = data["is_deviation"].astype(int)

    X_train, X_test, y_train, y_test = train_test_split(
        X,
        y,
        test_size=0.2,
        random_state=42,
        stratify=y
    )

    model = RandomForestClassifier(
        n_estimators=100,
        random_state=42,
        class_weight="balanced"
    )

    model.fit(X_train, y_train)

    predictions = model.predict(X_test)
    accuracy = accuracy_score(y_test, predictions)

    joblib.dump(model, MODEL_PATH)

    return accuracy


def predict_deviation(
    gps_accuracy,
    speed,
    distance_from_route,
    heading_change
):
    if not os.path.exists(MODEL_PATH):
        return {
            "status": "model_not_trained",
            "message": "Collect and label real GPS data before prediction."
        }

    try:
        import pandas as pd
        import joblib

        model = joblib.load(MODEL_PATH)

        features = pd.DataFrame([{
            "gps_accuracy": gps_accuracy,
            "speed": speed,
            "distance_from_route": distance_from_route,
            "heading_change": heading_change
        }])

        prediction = int(model.predict(features)[0])

        probability = float(
            model.predict_proba(features)[0][1]
        )

        return {
            "deviation_prediction": prediction,
            "risk_probability": round(probability, 3)
        }

    except Exception as error:
        return {
            "status": "model_error",
            "message": str(error)
        }
