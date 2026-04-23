<?php
ini_set('display_errors', 1);
error_reporting(E_ALL);

// Use your actual Live keys here
$key = "rWWWv9W3yQFgdwFyEUqZ6lwf1CWp2rod";
$secret = "ZKvASVj5ysdkTUqkGMgVQb9IMTE";

$ch = curl_init("https://pay.pesapal.com/v3/api/Auth/RequestToken");
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
curl_setopt($ch, CURLOPT_HTTPHEADER, array('Content-Type: application/json'));
curl_setopt($ch, CURLOPT_POST, true);
curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode(array("consumer_key" => $key, "consumer_secret" => $secret)));
curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false); 
$auth_res = curl_exec($ch);
$auth_data = json_decode($auth_res);

if (isset($auth_data->token)) {
    $token = $auth_data->token;
    curl_setopt($ch, CURLOPT_URL, "https://pay.pesapal.com/v3/api/URLSetup/GetIpnList");
    curl_setopt($ch, CURLOPT_POST, false);
    curl_setopt($ch, CURLOPT_HTTPHEADER, array("Authorization: Bearer $token", "Accept: application/json"));
    $list = curl_exec($ch);
    echo "<h1>IPN Results:</h1><pre>" . htmlspecialchars($list) . "</pre>";
} else {
    echo "Auth Failed: " . htmlspecialchars($auth_res);
}
curl_close($ch);
?>
