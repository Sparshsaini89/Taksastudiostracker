@echo off
rem Double-click to start Taksa Studios costing, then open http://localhost:4317
cd /d "%~dp0"
start "" http://localhost:4317
node --disable-warning=ExperimentalWarning server\server.js
pause
