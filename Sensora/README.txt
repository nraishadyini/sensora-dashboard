WINDMON SIMPLE DASHBOARD
========================

FILES
-----
index.html
css/style.css
js/dashboard.js
config.php
api/latest.php
api/history.php
api/insert.php

INSTALLATION
------------
1. Copy the WINMON folder into C:\xampp\htdocs\WINMON
   (or copy these files into your existing WINMON folder).
2. Keep your existing MySQL database windmon_db and table sensor_readings.
   This package does not include a database reset or drop command.
3. Check config.php database credentials.
4. Check the API key in api/insert.php matches the X-API-Key sent by Pico W.
5. Start Apache and MySQL.
6. Open http://localhost/WINMON/index.html

IMPORTANT
---------
- The dashboard fetches real readings from api/latest.php.
- It refreshes automatically every 30 seconds and has a manual refresh button.
- The dashboard uses the existing MySQL table and does not insert demo readings.
- Keep your API key private. Change the placeholder to a long random key
  and use the same key in the Pico W code.
- Do not expose a development XAMPP server directly to the public internet.
