<?php
require_once __DIR__ . "/../config.php";

header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store");

try {
    $limit = isset($_GET["limit"]) ? (int)$_GET["limit"] : 50;
    $limit = max(1, min($limit, 500));

    $stmt = $conn->query(
        "SELECT * FROM sensor_readings
         ORDER BY recorded_at DESC, id DESC
         LIMIT $limit"
    );

    echo json_encode(array_reverse($stmt->fetchAll()));
} catch (PDOException $e) {
    http_response_code(500);
    echo json_encode(["error" => "Unable to retrieve history"]);
}
?>
