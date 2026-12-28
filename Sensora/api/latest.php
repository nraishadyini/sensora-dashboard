<?php
require_once __DIR__ . "/../config.php";

header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store");

try {
    $stmt = $conn->query(
        "SELECT * FROM sensor_readings
         ORDER BY recorded_at DESC, id DESC
         LIMIT 1"
    );
    $data = $stmt->fetch();
    echo json_encode($data ?: null);
} catch (PDOException $e) {
    http_response_code(500);
    echo json_encode(["error" => "Unable to retrieve latest reading"]);
}
?>
