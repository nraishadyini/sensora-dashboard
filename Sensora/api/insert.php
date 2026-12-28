<?php
require_once __DIR__ . "/../config.php";

header("Content-Type: application/json; charset=utf-8");

if ($_SERVER["REQUEST_METHOD"] !== "POST") {
    http_response_code(405);
    echo json_encode(["success" => false, "message" => "POST method required"]);
    exit;
}

// Set this to the same private key used by the Pico W.
// This starter retains the key value previously used in the local test.
$expectedKey = "CHANGE_THIS_TO_A_LONG_RANDOM_SECRET";
$providedKey = $_SERVER["HTTP_X_API_KEY"] ?? "";

if (!hash_equals($expectedKey, $providedKey)) {
    http_response_code(401);
    echo json_encode(["success" => false, "message" => "Unauthorized"]);
    exit;
}

$data = json_decode(file_get_contents("php://input"), true);

if (!is_array($data) ||
    !isset($data["wind_direction"], $data["wind_compass"]) ||
    !is_numeric($data["wind_direction"])) {
    http_response_code(400);
    echo json_encode(["success" => false, "message" => "Invalid or missing wind data"]);
    exit;
}

$direction = (float)$data["wind_direction"];
$compass = strtoupper(trim((string)$data["wind_compass"]));
$allowed = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

if ($direction < 0 || $direction >= 360 || !in_array($compass, $allowed, true)) {
    http_response_code(422);
    echo json_encode(["success" => false, "message" => "Invalid wind direction"]);
    exit;
}

function optionalNumber($data, $key) {
    if (!isset($data[$key]) || $data[$key] === "") return null;
    return is_numeric($data[$key]) ? (float)$data[$key] : null;
}

try {
    $stmt = $conn->prepare(
        "INSERT INTO sensor_readings
        (wind_direction, wind_compass, temperature, humidity, air_pressure, light_intensity)
        VALUES (?, ?, ?, ?, ?, ?)"
    );

    $stmt->execute([
        $direction,
        $compass,
        optionalNumber($data, "temperature"),
        optionalNumber($data, "humidity"),
        optionalNumber($data, "air_pressure"),
        optionalNumber($data, "light_intensity")
    ]);

    echo json_encode([
        "success" => true,
        "message" => "Sensor data inserted successfully",
        "id" => $conn->lastInsertId()
    ]);
} catch (PDOException $e) {
    http_response_code(500);
    echo json_encode(["success" => false, "message" => "Database insert failed"]);
}
?>
